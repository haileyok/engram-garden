-- atproto 0.6.0 names a space at:space/{authority}/{type}/{skey}; the
-- Spaces alphas named it at://{authority}/space/{type}/{skey}. Rewrite the
-- space URIs stored in the old form. A space with rows in both forms keeps
-- the new one.

DELETE FROM grants o
WHERE o.space LIKE 'at://%/space/%'
  AND EXISTS (SELECT 1 FROM grants n
              WHERE n.space = regexp_replace(o.space, '^at://([^/]+)/space/', 'at:space/\1/'));
UPDATE grants
SET space = regexp_replace(space, '^at://([^/]+)/space/', 'at:space/\1/')
WHERE space LIKE 'at://%/space/%';

DELETE FROM registered_spaces o
WHERE o.space LIKE 'at://%/space/%'
  AND EXISTS (SELECT 1 FROM registered_spaces n
              WHERE n.space = regexp_replace(o.space, '^at://([^/]+)/space/', 'at:space/\1/'));
UPDATE registered_spaces
SET space = regexp_replace(space, '^at://([^/]+)/space/', 'at:space/\1/')
WHERE space LIKE 'at://%/space/%';

UPDATE oauth_pending
SET space = regexp_replace(space, '^at://([^/]+)/space/', 'at:space/\1/')
WHERE space LIKE 'at://%/space/%';
