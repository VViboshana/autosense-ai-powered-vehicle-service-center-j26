/*
    Services the centre offers, with the usual time each takes (used until a maintenance forecast is available).
    Applied on every `npm run db:migrate`; safe to re-run (it also refreshes the minutes).

    Minutes come from a Sri Lankan authorised dealer's standard labour times (median across vehicle models), as the sum
    of the operations named on each line. Kept as our own estimate where the dealer's time includes paint drying or
    gas/vacuum waiting (body, AC) or the dealer has no matching operation (hybrid, EV).
*/
INSERT INTO workshop.service_types (code, name, default_minutes) VALUES
    ('FULL_SERVICE',   'Full service',          192),  -- lift service incl. oil, filter, gear oil, checks 3.2 h
    ('BRAKE_SERVICE',  'Brake service',         151),  -- disc pads 1.0 h x 2 wheels + brake & suspension check 0.52 h
    ('OIL_CHANGE',     'Oil & filter change',    48),  -- engine oil 0.4 h + oil filter 0.4 h
    ('BODY_REPAIR',    'Body repair',           360),  -- own estimate (dealer repaint time includes drying)
    ('AC_REPAIR',      'AC repair',              75),  -- own estimate (dealer regas time includes vacuum waiting)
    ('HYBRID_CHECK',   'Hybrid battery check',   90),  -- own estimate (no dealer operation)
    ('EV_BATTERY',     'Battery health check',   60),  -- own estimate (no dealer operation)
    ('ENGINE_REPAIR',  'Engine repair',         144),  -- typical engine job: median of 75 engine operations, 2.4 h
    -- What the damage inspection can suggest besides body repair (member 2's repair guide, repair-v1)
    ('GLASS_REPLACEMENT', 'Glass replacement',  126),  -- door glass 2.1 h
    ('LIGHTING_REPAIR',   'Lighting repair',     60),  -- headlamp unit 1.0 h
    ('TYRE_SERVICE',      'Tyre service',        70),  -- refit tyre 0.4 h + balance one wheel 0.76 h
    -- What the sound inspection can suggest (member 2's mechanical guide, sound-repair-v1)
    ('BATTERY_SERVICE',   'Battery service',     24),  -- replace battery 0.4 h
    ('STEERING_SERVICE',  'Steering service',    65),  -- change & bleed power steering fluid 1.08 h
    ('BELT_REPLACEMENT',  'Belt replacement',    30)   -- replace drive belt 0.5 h
ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name, default_minutes = EXCLUDED.default_minutes;
