<?php
declare(strict_types=1);
require_once __DIR__ . '/ApplicationPrivacy.php';
require_once __DIR__ . '/ApplicationHistory.php';
require_once __DIR__ . '/NominationRevisionPolicy.php';

function getFullApplication(PDO $db, string $appId): ?array {
    $conferral = AWARD_CONFERRAL_HISTORY;
    $revocation = AWARD_REVOCATION_ACTION;
    $stmt = $db->prepare("SELECT id, application_number, award_id, award_name, award_year,
        nominee_id, nominee_name, employee_id, position_title, office_id, office_name,
        division_section, employment_category, contact_number, email, barangay,
        nomination_type, nominator_id, nominator_name, nominator_position,
        nominating_office, nominating_office_id, nomination_origin, submission_account_name, submission_account_role, justification, accomplishments, supporting_narrative,
        date_of_nomination, status, processing_stage, required_action, remarks,
        final_weighted_score, deliberation_remarks, deliberation_decision,
        deliberation_date, award_date, archived_at, created_at, updated_at,
        CASE WHEN status = 'Awarded' THEN
            (SELECT COUNT(*) FROM application_history WHERE application_id = applications.id AND $conferral)
        END AS award_conferral_version,
        EXISTS (SELECT 1 FROM application_history WHERE application_id = applications.id AND action = '$revocation')
            AS has_revoked_award
        FROM applications WHERE id = :id");
    $stmt->execute([':id' => $appId]);
    $app = $stmt->fetch();

    if (!$app) {
        return null;
    }

    $app['award_year'] = (int)$app['award_year'];
    if ($app['award_conferral_version'] !== null) $app['award_conferral_version'] = (int)$app['award_conferral_version'];
    $app['has_revoked_award'] = (bool)$app['has_revoked_award'];
    $app['final_weighted_score'] = $app['final_weighted_score'] !== null ? (float)$app['final_weighted_score'] : null;
    $assignmentStmt = $db->prepare("SELECT aea.*, p.full_name AS evaluator_name FROM application_evaluator_assignments aea JOIN profiles p ON p.id = aea.evaluator_id WHERE aea.application_id = :id ORDER BY aea.sequence_no, aea.assigned_at");
    $assignmentStmt->execute([':id' => $appId]);
    $app['evaluator_assignments'] = $assignmentStmt->fetchAll();

    $docStmt = $db->prepare("SELECT * FROM application_documents WHERE application_id = :id ORDER BY uploaded_at ASC");
    $docStmt->execute([':id' => $appId]);
    $documents = $docStmt->fetchAll();
    foreach ($documents as &$document) {
        $document['file_size'] = $document['file_size'] !== null ? (int)$document['file_size'] : null;
        $document['file_url'] = $document['file_url'] !== '' ? public_document_url((string)$document['id']) : '';
    }
    $app['documents'] = $documents;

    $app['endorsement'] = current_nomination_endorsement($db, $appId);
    $revision = nomination_revision($db, $appId, false);
    $active = $revision && $revision['active_application_id'] !== null;
    $app['revision_request'] = $revision ? revision_request_summary($revision) : null;
    $app['revision_active'] = $active;
    $app['can_require_revision'] = !$app['archived_at'] && !$active && $app['nominator_id'] && nomination_revision_eligible($app);
    $app['can_correct'] = !$active && ordinary_correction_eligible($app);
    $archive = $db->prepare('SELECT 1 FROM nomination_document_history WHERE application_id = ? LIMIT 1');
    $archive->execute([$appId]);
    $app['has_archived_attachments'] = (bool)$archive->fetchColumn();
    $app['nomination_version'] = nomination_version_number($db, $appId);
    $signatureTable = $app['nomination_version'] === 1 ? 'nomination_signatures' : 'nomination_revision_signatures';
    $signatureStmt = $db->prepare("SELECT signed_at FROM $signatureTable WHERE application_id = ?" . ($app['nomination_version'] > 1 ? ' AND version_number = ?' : ''));
    $signatureStmt->execute($app['nomination_version'] === 1 ? [$appId] : [$appId, $app['nomination_version']]);
    $app['signature_signed_at'] = $signatureStmt->fetchColumn() ?: null;

    $evalStmt = $db->prepare("SELECT * FROM evaluations WHERE application_id = :id ORDER BY created_at ASC");
    $evalStmt->execute([':id' => $appId]);
    $evaluations = $evalStmt->fetchAll();

    foreach ($evaluations as &$evaluation) {
        $evaluation['total_raw_score'] = (float)$evaluation['total_raw_score'];
        $evaluation['weighted_percentage'] = (float)$evaluation['weighted_percentage'];
        $evaluation['total_score'] = (float)$evaluation['weighted_percentage'];
        $evaluation['is_submitted'] = (bool)$evaluation['is_submitted'];
        $evaluation['version_number'] = (int)$evaluation['version_number'];
        $evaluation['revision_count'] = $evaluation['version_number'] - 1;

        $scoreStmt = $db->prepare("SELECT * FROM evaluation_scores WHERE evaluation_id = :eval_id ORDER BY created_at ASC");
        $scoreStmt->execute([':eval_id' => $evaluation['id']]);
        $scores = $scoreStmt->fetchAll();
        foreach ($scores as &$score) {
            $score['weight_percentage'] = (float)$score['weight_percentage'];
            $score['max_score'] = (float)$score['max_score'];
            $score['score'] = (float)$score['score'];
            $score['weighted_score'] = isset($score['weighted_score']) ? (float)$score['weighted_score'] : 0.0;
            $score['raw_score'] = (float)$score['score'];
            $score['evaluator_remarks'] = $score['remarks'] ?? '';
        }
        $evaluation['scores'] = $scores;
    }
    $app['evaluations'] = $evaluations;
    $app['stage'] = $app['processing_stage'];

    return $app;
}

function findSubmittedNomination(PDO $db, string $appId, array $actor, array $data): ?array {
    $stmt = $db->prepare('SELECT nominator_id, award_id, nominee_name, office_id FROM applications WHERE id = :id');
    $stmt->execute([':id' => $appId]);
    $existing = $stmt->fetch();
    if (!$existing) {
        return null;
    }

    if ((string)$existing['nominator_id'] !== (string)$actor['id']
        || (string)$existing['award_id'] !== (string)$data['award_id']
        || (string)$existing['nominee_name'] !== trim((string)$data['nominee_name'])
        || (string)$existing['office_id'] !== (string)$data['office_id']) {
        sendResponse(409, [], 'This submission ID already belongs to another nomination.');
    }

    return getFullApplication($db, $appId);
}

function navigation_counts(PDO $db, array $actor): array {
    $roles = $actor['roles'];
    $queries = [];
    $params = [];
    $offices = assigned_office_ids($actor);
    if ($offices && in_array('HEAD_OF_OFFICE', $roles, true)) {
        $slots = implode(',', array_fill(0, count($offices), '?'));
        $queries['pendingEndorsement'] = "SELECT COUNT(*) FROM applications WHERE office_id IN ($slots)
            AND processing_stage = 'Endorsement' AND status IN ('Submitted', 'For Endorsement')";
        $params = $offices;
    }
    if (in_array('EVALUATOR', $roles, true)) {
        $queries['pendingEvaluation'] = "SELECT COUNT(*) FROM application_evaluator_assignments x
            JOIN applications a ON a.id = x.application_id WHERE x.evaluator_id = ?
            AND x.status IN ('Pending', 'In Progress') AND a.processing_stage = 'Evaluation'
            AND a.status IN ('For Evaluation', 'Under Evaluation')";
        $params[] = $actor['id'];
    }
    if (array_intersect(['ADMINISTRATOR', 'SECRETARIAT'], $roles)) {
        $queries['pendingVerification'] = "SELECT COUNT(*) FROM applications WHERE processing_stage = 'Document Verification'
            AND status IN ('Submitted', 'Endorsed', 'For Verification')";
        $queries['forDeliberation'] = "SELECT COUNT(*) FROM applications WHERE processing_stage = 'Deliberation'
            AND status IN ('For Deliberation', 'Evaluation Completed', 'Approved')";
    }
    if (array_intersect(['HEAD_OF_OFFICE', 'NOMINEE'], $roles)) {
        $queries['myApplications'] = "SELECT COUNT(*) FROM applications WHERE status <> 'Draft' AND (nominator_id = ? OR nominee_id = ?)";
        array_push($params, $actor['id'], $actor['id']);
    }
    $counts = array_fill_keys(['pendingEndorsement', 'pendingEvaluation', 'pendingVerification', 'forDeliberation', 'myApplications'], 0);
    if (!$queries) return $counts;
    $columns = [];
    foreach ($queries as $name => $sql) $columns[] = "($sql) AS $name";
    $statement = $db->prepare('SELECT ' . implode(', ', $columns));
    $statement->execute($params);
    return array_replace($counts, array_map('intval', $statement->fetch(PDO::FETCH_ASSOC)));
}

function listApplications(PDO $db, array $actor): array {
    $role = $actor['role'];
    if ($role === 'ADMINISTRATOR') {
        $stmt = $db->prepare('SELECT id FROM applications ORDER BY created_at DESC');
        $stmt->execute();
    } elseif ($role === 'EVALUATOR') {
        $stmt = $db->prepare("SELECT a.id FROM applications a WHERE a.status <> 'Draft' AND EXISTS (SELECT 1 FROM application_evaluator_assignments x WHERE x.application_id = a.id AND x.evaluator_id = :id AND x.status <> 'Reassigned') ORDER BY a.created_at DESC");
        $stmt->execute([':id' => $actor['id']]);
    } elseif ($role === 'SECRETARIAT') {
        $stmt = $db->prepare("SELECT id FROM applications WHERE (processing_stage IN ('Document Verification', 'Evaluation', 'Deliberation', 'Final Decision', 'Awarded') OR nominator_id = ?) AND status <> 'Draft' ORDER BY created_at DESC");
        $stmt->execute([$actor['id']]);
    } elseif ($role === 'HEAD_OF_OFFICE') {
        $officeIds = assigned_office_ids($actor);
        $placeholders = implode(',', array_fill(0, max(1, count($officeIds)), '?'));
        $stmt = $db->prepare("SELECT id FROM applications WHERE nominator_id = ? OR nominee_id = ? OR (office_id IN ($placeholders) AND status <> 'Draft') ORDER BY created_at DESC");
        $stmt->execute(array_merge([$actor['id'], $actor['id']], $officeIds ?: ['']));
    } else {
        $stmt = $db->prepare('SELECT id FROM applications WHERE nominator_id = :id OR nominee_id = :nominee_id ORDER BY created_at DESC');
        $stmt->execute([':id' => $actor['id'], ':nominee_id' => $actor['id']]);
    }
    $ids = $stmt->fetchAll(PDO::FETCH_COLUMN);
    // Committee lists include historical nominations whose categories are inactive.
    $awardTypes = in_array($role, ['ADMINISTRATOR', 'SECRETARIAT'], true)
        ? $db->query('SELECT id, is_on_the_spot FROM awards')->fetchAll(PDO::FETCH_KEY_PAIR)
        : [];
    $results = [];
    foreach ($ids as $id) {
        $application = getFullApplication($db, (string)$id);
        if ($application && canViewApplication($application, $actor)) {
            if (isset($awardTypes[$application['award_id']])) {
                $application['award_is_on_the_spot'] = (bool)$awardTypes[$application['award_id']];
            }
            $results[] = application_for_actor($application, $actor);
        }
    }

    return $results;
}
