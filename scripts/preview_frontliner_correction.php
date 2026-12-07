<?php
declare(strict_types=1);

if (PHP_SAPI !== 'cli' || !isset($db) || getenv('ELEVATE_FRONTLINER_CAPTURE') !== '1') {
    http_response_code(403);
    exit();
}

// TiDB does not enforce READ ONLY transactions. This command executes SELECTs and rolls back.
$db->beginTransaction();
try {
    $targetRef = 'PRAISE-2026-00001';
    $winnerRef = 'PRAISE-2026-00007';
    $query = static function (string $sql, array $parameters = []) use ($db): array {
        $stmt = $db->prepare($sql);
        $stmt->execute($parameters);
        return $stmt->fetchAll();
    };
    $rows = array_column($query('SELECT * FROM applications WHERE application_number IN (?, ?)', [$targetRef, $winnerRef]), null, 'application_number');
    $target = $rows[$targetRef] ?? null;
    $winner = $rows[$winnerRef] ?? null;
    if (!$target || !$winner) throw new RuntimeException('Both exact nomination references are required.');
    $category = $query('SELECT id, name, is_on_the_spot FROM awards WHERE id = ?', [$target['award_id']])[0] ?? null;
    if (!$category || $category['name'] !== 'Best Frontliner' || $category['is_on_the_spot']
        || $target['award_id'] !== $winner['award_id'] || (int)$target['award_year'] !== 2026 || (int)$winner['award_year'] !== 2026
        || $target['nominee_name'] !== 'Fediric V. Acosta' || $winner['nominee_name'] !== 'Conrad A. Rosel'
        || (float)$target['final_weighted_score'] !== 95.68 || (float)$winner['final_weighted_score'] !== 98.45
        || $target['status'] !== 'Awarded' || $winner['status'] !== 'Awarded') {
        throw new RuntimeException('The specified nominations differ from the proposed correction. Review the references before proceeding.');
    }
    $winningReferences = array_column($query("SELECT application_number FROM applications
        WHERE award_id = ? AND award_year = ? AND status = 'Awarded' ORDER BY application_number",
        [$category['id'], 2026]), 'application_number');
    if ($winningReferences !== [$targetRef, $winnerRef]) {
        throw new RuntimeException('The category and year have a different set of recorded winners. Review before proceeding.');
    }
    $ids = [$target['id'], $winner['id']];
    $backup = ['category' => $category, 'applications' => $rows];
    foreach (['application_history', 'application_documents', 'evaluations', 'notifications'] as $table) {
        $backup[$table] = $query("SELECT * FROM $table WHERE application_id IN (?, ?) ORDER BY id", $ids);
    }
    $backup['evaluation_scores'] = $query('SELECT s.* FROM evaluation_scores s
        JOIN evaluations e ON e.id = s.evaluation_id WHERE e.application_id IN (?, ?) ORDER BY s.id', $ids);
    $approvalCount = count(array_filter($backup['application_history'], static fn(array $record): bool =>
        $record['application_id'] === $target['id'] && $record['previous_status'] === 'For Deliberation'
        && $record['new_status'] === 'Approved' && $record['action'] === 'PRAISE Committee Deliberation: Approved'));
    $tables = $query("SELECT table_name FROM information_schema.tables WHERE table_schema = DATABASE()
        AND (LOWER(table_name) LIKE '%certificate%' OR LOWER(table_name) LIKE '%incentive%')");
    $review = [
        'recorded_winners' => $winningReferences,
        'target_current_stage' => $target['processing_stage'],
        'target_award_date' => $target['award_date'],
        'target_committee_decision' => $target['deliberation_decision'],
        'approval_records_for_target' => $approvalCount,
        'matching_certificate_or_incentive_tables' => array_column($tables, 'table_name'),
        'backup_row_counts' => array_map('count', array_intersect_key($backup, array_flip([
            'applications', 'application_history', 'application_documents', 'evaluations', 'evaluation_scores', 'notifications',
        ]))),
    ];
    echo json_encode(['review' => $review, 'backup' => $backup], JSON_THROW_ON_ERROR);
} finally {
    if ($db->inTransaction()) $db->rollBack();
}
