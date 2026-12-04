-- 1 when the sign-in asked to stay signed in: a year, renewed on every visit; 0 ends with the browser
-- sessions from before the choice existed kept a cookie for 30 days, so they count as remembered
ALTER TABLE sessions ADD COLUMN remember INTEGER NOT NULL DEFAULT 1;
