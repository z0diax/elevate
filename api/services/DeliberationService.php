<?php
declare(strict_types=1);

function handle_begin_deliberation(PDO $db, array $actor, string $appId): void {
    if (!in_array($actor['role'], ['SECRETARIAT', 'ADMINISTRATOR'], true)) sendResponse(403, [], 'Only Secretariat or an Administrator can start deliberation.');
    $db->beginTransaction();
    try {
        $current = lock_nomination($db, $appId);
        guard_nomination_processing($db, $current);
        if (!$current || $current['processing_stage'] !== 'Evaluation' || $current['status'] !== 'Evaluation Completed' || $current['final_weighted_score'] === null) {
            $db->rollBack();
            sendResponse(409, [], 'All evaluations must be completed before deliberation starts.');
        }
        $assignmentStmt = $db->prepare("SELECT status FROM application_evaluator_assignments WHERE application_id = :id FOR UPDATE");
        $assignmentStmt->execute([':id' => $appId]);
        $active = array_values(array_filter($assignmentStmt->fetchAll(PDO::FETCH_COLUMN), static fn($status) => $status !== 'Reassigned'));
        if (!$active || count(array_filter($active, static fn($status) => $status === 'Completed')) !== count($active)) {
            $db->rollBack();
            sendResponse(409, [], 'All assigned evaluators must submit before deliberation starts.');
        }
        $db->prepare("UPDATE applications SET processing_stage = 'Deliberation', status = 'For Deliberation', required_action = 'PRAISE Committee deliberation in progress.' WHERE id = :id")
            ->execute([':id' => $appId]);
        addHistory($db, $appId, $actor, 'Deliberation Started', 'Evaluation Completed', 'For Deliberation');
        $db->commit();
    } catch (Throwable $e) {
        if ($db->inTransaction()) $db->rollBack();
        sendInternalError($e, 'applications.php:begin_deliberation', 'Failed to start deliberation.');
    }
    sendResponse(200, application_for_actor(getFullApplication($db, $appId), $actor), 'Deliberation started.');
}

function handle_deliberation(PDO $db, array $actor, array $data, string $appId, array $current): void {
    if (!in_array($actor['role'], ['SECRETARIAT', 'ADMINISTRATOR'], true)) {
        sendResponse(403, [], 'Only Secretariat or an Administrator can record the committee decision.');
    }
    $decision = $data['decision'] ?? 'Approved';
    if (!in_array($decision, ['Approved', 'Not Approved'], true)) sendResponse(400, [], 'Invalid committee decision.');
    $remarks = trim((string)($data['remarks'] ?? ''));
    $awardNow = !empty($data['award_now']);

    if ($awardNow && $decision !== 'Approved') {
        sendResponse(400, [], 'An award can only be conferred after approval.');
    }

    $newStatus = $awardNow ? 'Awarded' : $decision;
    $stage = $awardNow ? 'Awarded' : 'Final Decision';
    $requiredAction = $awardNow ? 'Award conferred and incentive released.' : "Committee decision: {$decision}";

    // Read committed gives the winner query a fresh snapshot after waiting for
    // the category lock. TiDB honors the pessimistic hint.
    $db->exec('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
    $db->exec('BEGIN /*T! PESSIMISTIC */');
    try {
        $locked = lock_nomination($db, $appId);
        guard_nomination_processing($db, $locked, $current);

        if ($decision === 'Approved') {
            // The category row exists even when there is no winner to lock.
            $category = $db->prepare('SELECT name, min_qualifying_score, is_on_the_spot FROM awards WHERE id = ? FOR UPDATE');
            $category->execute([$locked['award_id']]);
            $award = $category->fetch();
            $finalScore = $locked['final_weighted_score'];
            $minimumScore = $award['min_qualifying_score'] ?? null;
            if ($minimumScore === null || $finalScore === null) {
                reject_nomination_change($db, 409, 'This nomination cannot be approved or awarded without an award qualifying standard and a completed evaluation score.');
            }
            if ((float)$finalScore < (float)$minimumScore) {
                reject_nomination_change($db, 409, sprintf(
                    'This nomination scored %s%%, below the award qualifying standard of %s%%. It cannot be approved or awarded.',
                    number_format((float)$finalScore, 2),
                    number_format((float)$minimumScore, 2)
                ));
            }
        }

        if ($awardNow) {
            if ($locked['status'] !== 'Approved' || $locked['deliberation_decision'] !== 'Approved') {
                reject_nomination_change($db, 409, 'Only an approved nomination can be conferred an award.');
            }
            if (!(bool)$award['is_on_the_spot']) {
                // Archived nominations retain their Awarded status and count here.
                $winners = $db->prepare("SELECT nominee_name FROM applications
                    WHERE award_id = ? AND award_year = ? AND status = 'Awarded'
                    LIMIT 2");
                $winners->execute([$locked['award_id'], $locked['award_year']]);
                $names = $winners->fetchAll(PDO::FETCH_COLUMN);
                if ($names) {
                    $message = count($names) === 1
                        ? sprintf('%s has already been conferred to %s for award year %d.', $award['name'], $names[0], $locked['award_year'])
                        : sprintf('%s has multiple recorded winners for award year %d. The committee must resolve the existing conferrals.', $award['name'], $locked['award_year']);
                    reject_nomination_change($db, 409, $message);
                }
            }
        } elseif ($locked['processing_stage'] !== 'Deliberation' || $locked['deliberation_decision'] !== null || $locked['status'] !== 'For Deliberation') {
            reject_nomination_change($db, 409, 'A committee decision has already been recorded for this nomination.');
        }

        $db->prepare("
            UPDATE applications
            SET status = :status,
                processing_stage = :stage,
                deliberation_decision = :decision,
                deliberation_remarks = :remarks,
                deliberation_date = CURRENT_DATE,
                award_date = :award_date,
                required_action = :required_action
            WHERE id = :id
        ")->execute([
            ':status' => $newStatus,
            ':stage' => $stage,
            ':decision' => $decision,
            ':remarks' => $remarks !== '' ? $remarks : null,
            ':award_date' => $awardNow ? date('Y-m-d') : null,
            ':required_action' => $requiredAction,
            ':id' => $appId,
        ]);

        addHistory($db, $appId, $actor, "PRAISE Committee Deliberation: {$decision}", $locked['status'], $newStatus, $remarks);
        $db->commit();
    } catch (Throwable $e) {
        if ($db->inTransaction()) $db->rollBack();
        sendInternalError($e, 'applications.php:deliberate', 'Failed to record deliberation.');
    }

    sendResponse(200, application_for_actor(getFullApplication($db, $appId), $actor), 'Deliberation decision recorded.');
}
