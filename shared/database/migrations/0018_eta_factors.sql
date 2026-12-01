/*
    Time engine (ETA) learning, step 3: how this workshop's real job times compare with the book times, per service type.
    Each retrain saves a new version of factors learned from finished jobs (bay entered -> marked ready), with a fair
    test (leave-one-out) of its error against the book times. Only the active version is used by the live ETAs; no
    active version = book times. Activate an older version to roll back. See backend/src/modules/eta/eta.learning.ts.
*/
CREATE TABLE workshop.eta_factor_versions (
    version_no  serial       PRIMARY KEY,
    method      varchar(30)  NOT NULL,                 -- e.g. eta-learning-v1
    jobs_used   integer      NOT NULL CHECK (jobs_used >= 0),
    fair_test   jsonb        NOT NULL DEFAULT '{}',    -- work-time error on the jobs used: book vs learned (leave-one-out)
    is_active   boolean      NOT NULL DEFAULT false,
    trained_at  timestamptz  NOT NULL DEFAULT now(),
    trained_by  integer      REFERENCES app.users (user_id)
);
CREATE UNIQUE INDEX ux_eta_factor_versions_active ON workshop.eta_factor_versions (is_active) WHERE is_active;

CREATE TABLE workshop.eta_factors (
    version_no      integer      NOT NULL REFERENCES workshop.eta_factor_versions (version_no),
    service_type_id integer      NOT NULL REFERENCES workshop.service_types (service_type_id),
    factor          numeric(6,3) NOT NULL CHECK (factor > 0),  -- 1.2 = jobs take 20% longer than the book time
    jobs            integer      NOT NULL CHECK (jobs > 0),     -- finished jobs it was learned from
    PRIMARY KEY (version_no, service_type_id)
);
