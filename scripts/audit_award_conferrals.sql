-- Read-only report of regular award category/year pairs with duplicate conferrals.
SELECT a.award_id, w.name AS award_category, a.award_year, conflicts.winner_count,
       a.application_number, a.award_date, a.archived_at
FROM applications a
JOIN awards w ON w.id = a.award_id
JOIN (
    SELECT award_id, award_year, COUNT(*) AS winner_count
    FROM applications
    WHERE status = 'Awarded'
    GROUP BY award_id, award_year
    HAVING COUNT(*) > 1
) conflicts ON conflicts.award_id = a.award_id AND conflicts.award_year = a.award_year
WHERE a.status = 'Awarded' AND w.is_on_the_spot = 0
ORDER BY a.award_id, a.award_year, a.application_number;
