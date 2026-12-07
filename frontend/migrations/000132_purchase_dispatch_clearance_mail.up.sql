CREATE TABLE public.purchase_dispatch_clearance_mail (
    id uuid PRIMARY KEY,
    quality_id uuid NOT NULL REFERENCES public.purchase_quality_cases(id),
    quality_version integer NOT NULL CHECK (quality_version > 0),
    method text NOT NULL CHECK (method IN ('erp', 'manual', 'legacy')),
    state text NOT NULL CHECK (state IN ('sending', 'sent', 'rejected', 'unconfirmed', 'reconciled')),
    recipient text NOT NULL DEFAULT '',
    subject text NOT NULL DEFAULT '',
    body text NOT NULL DEFAULT '',
    attachments jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(attachments) = 'array'),
    sent_date date,
    reference text NOT NULL DEFAULT '',
    recorded_by uuid,
    started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    CHECK ((method = 'erp') OR state = 'sent'),
    CHECK ((method = 'legacy' AND recorded_by IS NULL AND sent_date IS NULL) OR
        (method <> 'legacy' AND recorded_by IS NOT NULL AND recipient <> '' AND subject <> '' AND
        ((state = 'sent') = (sent_date IS NOT NULL))))
);

CREATE UNIQUE INDEX purchase_dispatch_clearance_mail_active ON public.purchase_dispatch_clearance_mail
    (quality_id, quality_version) WHERE state IN ('sending', 'sent', 'unconfirmed');

-- Existing issued clearances are evidence that these packages already passed this handoff.
INSERT INTO public.purchase_dispatch_clearance_mail (id, quality_id, quality_version, method, state, reference)
SELECT gen_random_uuid(), quality_id, quality_version, 'legacy', 'sent', id::text
FROM public.purchase_client_clearances WHERE is_active AND status = 'cleared';

CREATE FUNCTION public.require_purchase_dispatch_clearance_mail() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.purchase_dispatch_clearance_mail
        WHERE quality_id = NEW.quality_id AND quality_version = NEW.quality_version AND state = 'sent')
    THEN RAISE EXCEPTION 'Record the client dispatch-clearance email first'; END IF;
    RETURN NEW;
END $$;

CREATE TRIGGER purchase_client_clearance_mail_guard
BEFORE INSERT OR UPDATE ON public.purchase_client_clearances
FOR EACH ROW EXECUTE FUNCTION public.require_purchase_dispatch_clearance_mail();
