-- Up Migration

-- The priority meanings and the network type, in the words of the user's mockups. #317.
--
-- The user, 10 December 2026: the mockup's wording, "but kind of both": each meaning is the
-- mockup's, in the employee's own voice, with what #316's wording added kept in. They gave Low;
-- the other three follow it. The admin can change any of them later (SUP 51, #318).

UPDATE support_priority SET meaning = CASE code
    WHEN 'CRITICAL' THEN
        'I can''t work at all, or many people or a client are affected, and there is no way '
        'round it.'
    WHEN 'HIGH' THEN
        'I can''t do an important part of my job, and there is no way round it.'
    WHEN 'MEDIUM' THEN
        'Something is not working and it slows my work down, but I can carry on, more slowly '
        'or another way.'
    WHEN 'LOW' THEN
        'An inconvenience, a question, a small fault, or something that would be nice to have. '
        'I can still work normally.'
    END
 WHERE code IN ('CRITICAL', 'HIGH', 'MEDIUM', 'LOW');

UPDATE support_request_type SET name = 'Network / VPN' WHERE name = 'Network';

-- Down Migration

UPDATE support_request_type SET name = 'Network' WHERE name = 'Network / VPN';

UPDATE support_priority SET meaning = CASE code
    WHEN 'CRITICAL' THEN
        'Work has stopped for many people, or for a client, and there is no way round it.'
    WHEN 'HIGH' THEN
        'You cannot do an important part of your work, and there is no way round it.'
    WHEN 'MEDIUM' THEN
        'Something is not working, but you can carry on, more slowly or another way.'
    WHEN 'LOW' THEN
        'A question, a small fault, or something that would be nice to have.'
    END
 WHERE code IN ('CRITICAL', 'HIGH', 'MEDIUM', 'LOW');
