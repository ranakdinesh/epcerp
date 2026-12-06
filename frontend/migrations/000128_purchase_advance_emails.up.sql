CREATE TABLE public.purchase_advance_emails (
    notice_id uuid PRIMARY KEY REFERENCES public.communication_notices(id),
    state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'sending', 'accepted', 'failed', 'cancelled')),
    attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
    first_attempt_at timestamptz,
    next_attempt_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    lease_id uuid,
    lease_until timestamptz,
    provider_message_id text,
    finished_at timestamptz,
    CHECK ((state = 'sending') = (lease_id IS NOT NULL AND lease_until IS NOT NULL)),
    CHECK ((state IN ('accepted', 'failed', 'cancelled')) = (finished_at IS NOT NULL))
);

CREATE INDEX purchase_advance_emails_pending ON public.purchase_advance_emails (next_attempt_at, notice_id)
    WHERE state = 'pending';
CREATE INDEX purchase_advance_emails_sending ON public.purchase_advance_emails (lease_until, notice_id)
    WHERE state = 'sending';
