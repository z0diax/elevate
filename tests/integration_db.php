<?php
declare(strict_types=1);

require_once __DIR__ . '/test_database_guard.php';
require_test_database();
require_once __DIR__ . '/../api/config/database.php';

$mode = $argv[1] ?? '';
if (!in_array($mode, ['setup', 'cleanup', 'verify-empty', 'verify-cloud-file', 'block-revision-finalization', 'unblock-revision-finalization', 'seed-conferrals', 'hold-conferral-lock', 'count-conferral-waits', 'audit-conferrals'], true)) {
    throw new RuntimeException('Invalid fixture operation.');
}
$run = (string)(getenv('TEST_RUN_ID') ?: '');
if ($mode !== 'verify-empty' && !preg_match('/^[a-f0-9]{16}$/D', $run)) throw new RuntimeException('TEST_RUN_ID must be a random 16-character hex value.');
$db = (new Database())->getConnection();
if (!$db) throw new RuntimeException('The explicitly configured test database does not exist or cannot be reached. Create an empty *_test database first.');
$tables = $db->query('SHOW TABLES')->fetchAll(PDO::FETCH_COLUMN);
$id = static fn(string $name): string => 'test-' . $run . '-' . $name;

if ($mode === 'seed-conferrals') {
    $award = $db->prepare('INSERT INTO awards (id, name, code, award_year, min_qualifying_score, is_on_the_spot) VALUES (?, ?, ?, 2026, 85, ?)');
    foreach (['manual', 'other', 'spot', 'race', 'legacy'] as $name) {
        $award->execute([$id($name), 'Synthetic ' . $name . ' award', 'CONF' . $run . $name, (int)($name === 'spot')]);
    }
    $nomination = $db->prepare("INSERT INTO applications (
        id, application_number, award_id, award_name, award_year, nominee_name, position_title,
        office_id, office_name, employment_category, contact_number, email, nominator_id,
        nominator_name, nominator_position, nominating_office, justification, accomplishments,
        supporting_narrative, date_of_nomination, status, processing_stage, final_weighted_score,
        deliberation_decision, award_date, archived_at
    ) VALUES (?, ?, ?, ?, ?, ?, 'Officer', ?, 'Test office', 'Regular', '', '', ?,
        'Test filer', 'Officer', 'Test office', 'Synthetic', 'Synthetic', 'Synthetic', '2026-01-01',
        ?, ?, ?, ?, ?, ?)");
    foreach ([
        ['higher', 'manual', 2026, 99, 'For Deliberation'],
        ['lower', 'manual', 2026, 91, 'Approved'],
        ['next-year', 'manual', 2027, 90, 'Approved'],
        ['other-nominee', 'other', 2026, 90, 'Approved'],
        ['low-score', 'other', 2026, 84, 'Approved'],
        ['spot-one', 'spot', 2026, 90, 'Approved'],
        ['spot-two', 'spot', 2026, 91, 'Approved'],
        ['race-one', 'race', 2026, 90, 'Approved'],
        ['race-two', 'race', 2026, 91, 'Approved'],
        ['legacy-winner', 'legacy', 2024, 91, 'Awarded'],
        ['legacy-winner-two', 'legacy', 2024, 92, 'Awarded'],
        ['legacy-hopeful', 'legacy', 2024, 98, 'Approved'],
        ['legacy-single', 'legacy', 2025, 96, 'Awarded'],
        ['legacy-runner-up', 'legacy', 2025, 98, 'Approved'],
    ] as [$name, $category, $year, $score, $status]) {
        $nomination->execute([$id($name), $id('ref-' . $name), $id($category), 'Synthetic ' . $category . ' award',
            $year, 'Synthetic ' . $name, $id('office-one'), $id('filer'), $status,
            $status === 'Approved' ? 'Final Decision' : ($status === 'Awarded' ? 'Awarded' : 'Deliberation'), $score,
            $status === 'For Deliberation' ? null : 'Approved', $status === 'Awarded' ? "$year-01-02" : null,
            $name === 'legacy-winner' ? '2026-01-01' : null]);
    }
    $db->prepare("INSERT INTO application_documents (id, application_id, document_name, file_url, status) VALUES (?, ?, 'Synthetic evidence', '', 'Verified')")
        ->execute([$id('conferral-evidence'), $id('higher')]);
    exit;
}

if ($mode === 'audit-conferrals') {
    echo json_encode($db->query((string)file_get_contents(__DIR__ . '/../scripts/audit_award_conferrals.sql'))->fetchAll());
    exit;
}

if ($mode === 'hold-conferral-lock') {
    $db->beginTransaction();
    $lock = $db->prepare('SELECT id FROM awards WHERE id = ? FOR UPDATE');
    $lock->execute([$id('race')]);
    if (!$lock->fetchColumn()) throw new RuntimeException('Missing conferral race fixture.');
    echo "ready\n";
    fgets(STDIN);
    $db->rollBack();
    exit;
}

if ($mode === 'count-conferral-waits') {
    $queries = $db->query('SHOW FULL PROCESSLIST')->fetchAll();
    echo count(array_filter($queries, static fn(array $row): bool =>
        $row['db'] === getenv('TEST_DB_NAME') &&
        str_starts_with((string)$row['Info'], 'SELECT name, min_qualifying_score, is_on_the_spot FROM awards')
    ));
    exit;
}

if (in_array($mode, ['block-revision-finalization', 'unblock-revision-finalization'], true)) {
    $trigger = 'test_revision_failure_' . $run;
    if ($mode === 'block-revision-finalization') {
        $appId = $argv[2] ?? '';
        $app = $db->prepare('SELECT id FROM applications WHERE id = ? AND nominator_id = ?');
        $app->execute([$appId, "test-$run-filer"]);
        if (!$app->fetchColumn()) throw new RuntimeException('Revision fault injection requires a nomination from this test run.');
        $quotedAppId = $db->quote($appId);
        $db->exec("CREATE TRIGGER $trigger BEFORE INSERT ON nomination_revision_signatures FOR EACH ROW BEGIN
            IF NEW.application_id = $quotedAppId THEN
                SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Synthetic revision write failure';
            END IF;
        END");
    } else {
        $db->exec("DROP TRIGGER IF EXISTS $trigger");
    }
    exit;
}

if ($mode === 'verify-cloud-file') {
    require_once __DIR__ . '/../api/config/database_storage.php';
    $path = database_materialize_file((string)getenv('TEST_FILE_REFERENCE'), $db);
    if ($path === null || hash_file('sha256', $path) !== getenv('TEST_FILE_SHA256')) throw new RuntimeException('Stored file bytes differ.');
    echo "Stored file bytes verified.\n";
    exit;
}

if ($mode === 'verify-empty') {
    foreach ($tables as $table) {
        if ((int)$db->query('SELECT COUNT(*) FROM `' . str_replace('`', '``', $table) . '`')->fetchColumn() !== 0) {
            throw new RuntimeException('The dedicated test database still contains records.');
        }
    }
    echo "Dedicated test database contains no records.\n";
    exit;
}

if ($mode === 'setup') {
    if ($tables) {
        foreach ($tables as $table) {
            if ((int)$db->query('SELECT COUNT(*) FROM `' . str_replace('`', '``', $table) . '`')->fetchColumn() !== 0) {
                throw new RuntimeException('Test database contains records. Refusing to change it. Use an empty dedicated database.');
            }
        }
    } else {
        $sql = (string)file_get_contents(__DIR__ . '/../database.sql');
        $lines = preg_split('/\r\n|\r|\n/', $sql) ?: [];
        $sql = implode("\n", array_filter($lines, static fn(string $line): bool => !str_starts_with(ltrim($line), '--')));
        $statements = preg_split('/;\s*(?:\r?\n|$)/', $sql) ?: [];
        foreach ($statements as $statement) {
            $statement = trim($statement);
            if ($statement === '' || preg_match('/^(CREATE DATABASE|USE |INSERT INTO|DROP TABLE)/i', $statement)) continue;
            $db->exec($statement);
        }
    }
    if (getenv('TEST_CLOUD_STORAGE') === '1') {
        $db->exec((string)file_get_contents(__DIR__ . '/../database_migrations/20261117_cloud_storage.sql'));
    }
    $password = (string)(getenv('TEST_PASSWORD') ?: '');
    if (strlen($password) < 12) throw new RuntimeException('TEST_PASSWORD must be a random test-only password of at least 12 characters.');
    $hash = password_hash($password, PASSWORD_DEFAULT);
    $db->beginTransaction();
    try {
        $office = $db->prepare('INSERT INTO offices (id, name, code, head_name, head_title) VALUES (?, ?, ?, ?, ?)');
        foreach (['one', 'two', 'inactive'] as $suffix) $office->execute([$id('office-' . $suffix), 'Automated Test Office ' . $suffix, 'TEST' . $run . $suffix, 'Test Head', 'Head']);
        $db->prepare('UPDATE offices SET is_active = 0 WHERE id = ?')->execute([$id('office-inactive')]);
        $users = ['admin' => 'ADMINISTRATOR', 'secretary' => 'SECRETARIAT', 'head' => 'HEAD_OF_OFFICE', 'other-head' => 'HEAD_OF_OFFICE', 'filer' => 'NOMINEE', 'other-filer' => 'NOMINEE', 'A' => 'EVALUATOR', 'B' => 'EVALUATOR', 'C' => 'EVALUATOR', 'D' => 'EVALUATOR', 'E' => 'EVALUATOR', 'F' => 'EVALUATOR', 'inactive' => 'EVALUATOR', 'password-change' => 'EVALUATOR'];
        $insert = $db->prepare('INSERT INTO profiles (id, email, full_name, role, office_id, office_name, password_hash, is_active, must_change_password) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
        foreach ($users as $name => $role) {
            $other = $name === 'other-head';
            $insert->execute([$id($name), $name . '-' . $run . '@example.invalid', 'Automated Test ' . $name, $role,
                in_array($role, ['HEAD_OF_OFFICE', 'NOMINEE'], true) ? $id('office-' . ($other ? 'two' : 'one')) : null,
                in_array($role, ['HEAD_OF_OFFICE', 'NOMINEE'], true) ? 'Automated Test Office ' . ($other ? 'two' : 'one') : null,
                $hash, $name === 'inactive' ? 0 : 1, $name === 'password-change' ? 1 : 0]);
        }
        $award = $db->prepare('INSERT INTO awards (id, name, code, award_year, min_qualifying_score) VALUES (?, ?, ?, 2026, 85.00)');
        foreach (['one', 'two'] as $name) {
            $award->execute([$id('award-' . $name), 'Automated Test Award ' . $name, 'TEST' . $run . $name]);
            $db->prepare('INSERT INTO award_document_requirements (id, award_id, document_name, is_mandatory) VALUES (?, ?, ?, 1)')
                ->execute([$id('requirement-' . $name), $id('award-' . $name), 'Synthetic test attachment']);
            $db->prepare('INSERT INTO award_criteria (id, award_id, criterion_name, weight_percentage, max_score) VALUES (?, ?, ?, 100, 100)')
                ->execute([$id('criterion-' . $name), $id('award-' . $name), 'Synthetic test criterion']);
        }
        $db->prepare('INSERT INTO award_document_requirements (id, award_id, document_name, is_mandatory) VALUES (?, ?, ?, 0)')
            ->execute([$id('requirement-optional'), $id('award-two'), 'Optional revision attachment']);
        $db->commit();
    } catch (Throwable $error) {
        $db->rollBack();
        throw $error;
    }
    echo "Test fixtures ready.\n";
    exit;
}

// Setup refuses databases with records. Cleanup is therefore limited to this run's fixtures.
$db->exec('DROP TRIGGER IF EXISTS test_revision_failure_' . $run);
$like = 'test-' . $run . '-%';
$db->beginTransaction();
try {
    $appIds = $db->prepare('SELECT id FROM applications WHERE nominator_id LIKE ?');
    $appIds->execute([$like]);
    $apps = $appIds->fetchAll(PDO::FETCH_COLUMN);
    foreach ($apps as $app) {
        $db->prepare('DELETE FROM notifications WHERE application_id = ?')->execute([$app]);
        $db->prepare('DELETE FROM nomination_revision_requests WHERE application_id = ?')->execute([$app]);
        $db->prepare('DELETE FROM applications WHERE id = ?')->execute([$app]);
    }
    foreach (['awards', 'profiles', 'offices'] as $table) $db->prepare("DELETE FROM {$table} WHERE id LIKE ?")->execute([$like]);
    // Setup rejects all existing records, so every throttle row belongs to this run.
    $db->exec('DELETE FROM login_throttle');
    if (getenv('TEST_CLOUD_STORAGE') === '1') {
        // Setup refuses any preexisting records; these tables contain only this run.
        $db->exec('DELETE FROM praise_files');
        $db->exec('DELETE FROM praise_sessions');
        $db->exec('DELETE FROM report_settings');
    }
    $db->commit();
    echo "Test database fixtures removed.\n";
} catch (Throwable $error) {
    $db->rollBack();
    throw $error;
}
