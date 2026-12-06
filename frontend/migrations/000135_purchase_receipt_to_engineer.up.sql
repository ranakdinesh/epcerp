ALTER TABLE public.purchase_engineer_confirmations
    ALTER COLUMN grn_id DROP NOT NULL,
    ALTER COLUMN grn_version DROP NOT NULL,
    ADD COLUMN receipt_id uuid REFERENCES public.purchase_site_receipts(id),
    ADD COLUMN receipt_version integer,
    ADD CONSTRAINT purchase_engineer_confirmation_source CHECK (
        (grn_id IS NOT NULL AND grn_version IS NOT NULL AND receipt_id IS NULL AND receipt_version IS NULL)
        OR (grn_id IS NULL AND grn_version IS NULL AND receipt_id IS NOT NULL AND receipt_version IS NOT NULL AND receipt_version > 0)
    );

-- Freeze GRN writes. Current records and immutable audit events remain available.
CREATE FUNCTION public.archive_purchase_grns() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'GRN records are archived and read-only';
END $$;

CREATE TRIGGER purchase_grns_read_only BEFORE INSERT OR UPDATE ON public.purchase_grns
FOR EACH ROW EXECUTE FUNCTION public.archive_purchase_grns();

CREATE OR REPLACE FUNCTION public.protect_purchase_engineer_confirmations() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ DECLARE y purchase_site_receipts;x purchase_dispatches;c purchase_client_clearances;q purchase_quality_cases;r purchase_inspection_reports;i purchase_inspections;d jsonb;expected jsonb;BEGIN
 IF NEW.grn_id IS NOT NULL OR NEW.grn_version IS NOT NULL THEN
    RAISE EXCEPTION 'New engineer confirmation writes must use a site receipt';
 END IF;
 SELECT * INTO y FROM purchase_site_receipts WHERE id=NEW.receipt_id AND project_id=NEW.project_id AND package_id=NEW.package_id AND version=NEW.receipt_version AND status='delivered_at_site' AND is_active;
 IF y.id IS NULL THEN RAISE EXCEPTION 'Engineer confirmation needs the current delivered site receipt';END IF;
 SELECT * INTO x FROM purchase_dispatches WHERE id=y.dispatch_id AND project_id=NEW.project_id AND package_id=NEW.package_id AND version=y.dispatch_version AND status='dispatched' AND is_active;
 IF x.id IS NULL THEN RAISE EXCEPTION 'Current dispatched material is required';END IF;
 SELECT * INTO c FROM purchase_client_clearances WHERE id=x.clearance_id AND project_id=NEW.project_id AND package_id=NEW.package_id AND version=x.clearance_version AND status='cleared' AND is_active;
 IF c.id IS NULL THEN RAISE EXCEPTION 'Current client clearance is required';END IF;
 SELECT * INTO q FROM purchase_quality_cases WHERE id=c.quality_id AND version=c.quality_version AND is_active;
 IF q.id IS NULL OR NOT public.purchase_dispatch_support_ready(q.id, q.data, (NEW.updated_at AT TIME ZONE 'Asia/Kolkata')::date) THEN RAISE EXCEPTION 'Current verified quality is required';END IF;
 SELECT * INTO r FROM purchase_inspection_reports WHERE id=q.report_id AND version=q.report_version AND status='issued' AND is_active;
 IF r.id IS NULL THEN RAISE EXCEPTION 'Current issued IRN is required';END IF;
 SELECT * INTO i FROM purchase_inspections WHERE id=r.inspection_id AND version=r.inspection_version AND status='cleared' AND is_active;
 IF i.id IS NULL OR NOT EXISTS(SELECT 1 FROM purchase_acceptances WHERE id=i.acceptance_id AND version=i.acceptance_version AND status='accepted' AND is_active) OR NOT EXISTS(SELECT 1 FROM purchase_technical_cases WHERE id=i.technical_id AND version=i.technical_version AND state IN('approved','approved_with_comments') AND is_active) THEN RAISE EXCEPTION 'Site receipt source evidence is no longer current';END IF;
 expected=y.source_snapshot||jsonb_build_object('receipt_id',y.id,'receipt_version',y.version,'receipt_revision',y.revision,'arrival_date',y.data->'receipt'->>'arrival_date','receiving_officer',y.data->'receipt'->>'receiving_officer','packages_received',y.data->'receipt'->'packages_received','packages_condition',y.data->'receipt'->>'packages_condition','transit_damage_notes',y.data->'receipt'->>'transit_damage_notes','gate_entry_ref',y.data->'receipt'->>'gate_entry_ref');
 IF NEW.source_snapshot IS DISTINCT FROM expected THEN RAISE EXCEPTION 'Engineer confirmation source must equal its current site receipt';END IF;
 IF NEW.data->>'id' IS DISTINCT FROM NEW.id::text OR NEW.data->>'project_id' IS DISTINCT FROM NEW.project_id::text OR NEW.data->>'package_id' IS DISTINCT FROM NEW.package_id::text OR NEW.data->>'version' IS DISTINCT FROM NEW.version::text OR NEW.data->>'revision' IS DISTINCT FROM NEW.revision::text OR NEW.data->>'is_active' IS DISTINCT FROM NEW.is_active::text OR NEW.data->'source_snapshot' IS DISTINCT FROM NEW.source_snapshot OR NEW.data->'confirmation'->>'status' IS DISTINCT FROM NEW.status OR (NEW.data->>'created_at')::timestamptz IS DISTINCT FROM NEW.created_at OR (NEW.data->>'updated_at')::timestamptz IS DISTINCT FROM NEW.updated_at OR nullif(NEW.data->>'created_by_id','')::uuid IS DISTINCT FROM NEW.created_by_id OR nullif(NEW.data->>'updated_by_id','')::uuid IS DISTINCT FROM NEW.updated_by_id THEN RAISE EXCEPTION 'Engineer confirmation projection mismatch';END IF;
 IF NEW.created_by_id IS NULL OR NEW.updated_by_id IS NULL THEN RAISE EXCEPTION 'Use authenticated engineer confirmation attribution';END IF;
 d=NEW.data->'confirmation';
 IF NEW.status='confirmed' AND (length(trim(coalesce(d->>'engineer_name','')))=0 OR coalesce(d->>'confirmation_date','')='') THEN RAISE EXCEPTION 'Confirmed needs actual engineer and date';END IF;
 IF length(coalesce(d->>'engineer_name',''))>300 OR length(coalesce(d->>'designation',''))>200 OR length(coalesce(d->>'mbook_ref',''))>200 OR length(coalesce(d->>'work_package_ref',''))>200 OR length(coalesce(d->>'remarks',''))>4000 THEN RAISE EXCEPTION 'Engineer confirmation fields exceed limits';END IF;
 IF coalesce(d->>'confirmation_date','')<>'' AND ((d->>'confirmation_date')::date<(y.data->'receipt'->>'arrival_date')::date OR (d->>'confirmation_date')::date>(NEW.updated_at AT TIME ZONE 'Asia/Kolkata')::date) THEN RAISE EXCEPTION 'Confirmation follows actual site receipt and cannot be future';END IF;
 IF TG_OP='INSERT' AND (NEW.version<>1 OR NEW.revision<>1) THEN RAISE EXCEPTION 'Engineer confirmation begins at version/revision one';END IF;
 IF TG_OP='UPDATE' THEN
 IF NEW.id<>OLD.id OR NEW.project_id<>OLD.project_id OR NEW.package_id<>OLD.package_id OR NEW.created_at<>OLD.created_at OR NEW.created_by_id IS DISTINCT FROM OLD.created_by_id OR NEW.version<>OLD.version+1 THEN RAISE EXCEPTION 'Engineer confirmation ownership/audit must be retained';END IF;
 IF NEW.revision=OLD.revision THEN
 IF OLD.status='confirmed' OR NEW.source_snapshot IS DISTINCT FROM OLD.source_snapshot THEN RAISE EXCEPTION 'Confirmed or obsolete engineer confirmation needs revision';END IF;
 ELSIF NEW.revision<>OLD.revision+1 OR NEW.status<>'pending' OR d IS DISTINCT FROM jsonb_build_object('status','pending','confirmation_date','','engineer_name','','designation','','mbook_ref','','work_package_ref','','remarks','') THEN RAISE EXCEPTION 'Engineer confirmation revision resets pending and retains prior evidence';END IF;
 END IF;
 RETURN NEW;END $$;

CREATE OR REPLACE FUNCTION public.protect_finance_accounts_acceptance() RETURNS trigger
    LANGUAGE plpgsql
    AS $_$ DECLARE w purchase_engineer_confirmations;o purchase_orders;y purchase_site_receipts;x purchase_dispatches;c purchase_client_clearances;q purchase_quality_cases;r purchase_inspection_reports;i purchase_inspections;d jsonb;expected jsonb;BEGIN
 SELECT * INTO w FROM purchase_engineer_confirmations WHERE id=NEW.engineer_id AND project_id=NEW.project_id AND package_id=NEW.package_id AND version=NEW.engineer_version AND status='confirmed' AND is_active;
 IF w.id IS NULL THEN RAISE EXCEPTION 'Accounts acceptance needs current confirmed engineer evidence';END IF;
 SELECT * INTO o FROM purchase_orders WHERE id=(w.source_snapshot->>'order_id')::uuid AND project_id=NEW.project_id AND version=(w.source_snapshot->>'order_version')::integer AND state='released' AND is_active;
 IF o.id IS NULL THEN RAISE EXCEPTION 'Accounts acceptance needs its actual released PO';END IF;
 SELECT * INTO y FROM purchase_site_receipts WHERE id=(w.source_snapshot->>'receipt_id')::uuid AND project_id=NEW.project_id AND package_id=NEW.package_id AND version=(w.source_snapshot->>'receipt_version')::integer AND status='delivered_at_site' AND is_active;
 IF y.id IS NULL THEN RAISE EXCEPTION 'Accounts acceptance needs the current delivered site receipt';END IF;
 SELECT * INTO x FROM purchase_dispatches WHERE id=y.dispatch_id AND project_id=NEW.project_id AND package_id=NEW.package_id AND version=y.dispatch_version AND status='dispatched' AND is_active;
 IF x.id IS NULL THEN RAISE EXCEPTION 'Current dispatched material is required';END IF;
 SELECT * INTO c FROM purchase_client_clearances WHERE id=x.clearance_id AND project_id=NEW.project_id AND package_id=NEW.package_id AND version=x.clearance_version AND status='cleared' AND is_active;
 IF c.id IS NULL THEN RAISE EXCEPTION 'Current client clearance is required';END IF;
 SELECT * INTO q FROM purchase_quality_cases WHERE id=c.quality_id AND version=c.quality_version AND is_active;
 IF q.id IS NULL OR NOT public.purchase_dispatch_support_ready(q.id, q.data, (NEW.updated_at AT TIME ZONE 'Asia/Kolkata')::date) THEN RAISE EXCEPTION 'Current verified quality is required';END IF;
 SELECT * INTO r FROM purchase_inspection_reports WHERE id=q.report_id AND version=q.report_version AND status='issued' AND is_active;
 IF r.id IS NULL THEN RAISE EXCEPTION 'Current issued IRN is required';END IF;
 SELECT * INTO i FROM purchase_inspections WHERE id=r.inspection_id AND version=r.inspection_version AND status='cleared' AND is_active;
 IF i.id IS NULL OR NOT EXISTS(SELECT 1 FROM purchase_acceptances WHERE id=i.acceptance_id AND version=i.acceptance_version AND status='accepted' AND is_active) OR NOT EXISTS(SELECT 1 FROM purchase_technical_cases WHERE id=i.technical_id AND version=i.technical_version AND state IN('approved','approved_with_comments') AND is_active) THEN RAISE EXCEPTION 'Site receipt source evidence is no longer current';END IF;
 expected=w.source_snapshot||jsonb_build_object('engineer_id',w.id,'engineer_version',w.version,'engineer_revision',w.revision,'confirmation_date',w.data->'confirmation'->>'confirmation_date','engineer_name',w.data->'confirmation'->>'engineer_name','designation',w.data->'confirmation'->>'designation','mbook_ref',w.data->'confirmation'->>'mbook_ref','work_package_ref',w.data->'confirmation'->>'work_package_ref','engineer_remarks',w.data->'confirmation'->>'remarks','currency',o.source_snapshot->>'currency');
 IF NEW.source_snapshot IS DISTINCT FROM expected THEN RAISE EXCEPTION 'Accounts acceptance source must equal current engineer and released PO';END IF;
 IF NEW.data->>'id' IS DISTINCT FROM NEW.id::text OR NEW.data->>'project_id' IS DISTINCT FROM NEW.project_id::text OR NEW.data->>'package_id' IS DISTINCT FROM NEW.package_id::text OR NEW.data->>'version' IS DISTINCT FROM NEW.version::text OR NEW.data->>'revision' IS DISTINCT FROM NEW.revision::text OR NEW.data->>'is_active' IS DISTINCT FROM NEW.is_active::text OR NEW.data->'source_snapshot' IS DISTINCT FROM NEW.source_snapshot OR NEW.data->'acceptance'->>'status' IS DISTINCT FROM NEW.status OR (NEW.data->>'created_at')::timestamptz IS DISTINCT FROM NEW.created_at OR (NEW.data->>'updated_at')::timestamptz IS DISTINCT FROM NEW.updated_at OR nullif(NEW.data->>'created_by_id','')::uuid IS DISTINCT FROM NEW.created_by_id OR nullif(NEW.data->>'updated_by_id','')::uuid IS DISTINCT FROM NEW.updated_by_id THEN RAISE EXCEPTION 'Accounts acceptance projection mismatch';END IF;
 IF NEW.created_by_id IS NULL OR NEW.updated_by_id IS NULL THEN RAISE EXCEPTION 'Use authenticated Finance attribution';END IF;
 d=NEW.data->'acceptance';
 IF EXISTS(SELECT 1 FROM unnest(ARRAY['status','acceptance_date','officer_name','voucher_ref','booked_amount','notes']) k WHERE jsonb_typeof(d->k) IS DISTINCT FROM 'string') OR (SELECT count(*) FROM jsonb_object_keys(d))<>6 THEN RAISE EXCEPTION 'Use declared Accounts fields as strings';END IF;
 IF NEW.status='accepted' AND (length(trim(d->>'officer_name'))=0 OR d->>'acceptance_date'='') THEN RAISE EXCEPTION 'Accepted needs actual officer and date';END IF;
 IF length(d->>'officer_name')>300 OR length(d->>'voucher_ref')>200 OR length(d->>'notes')>4000 OR d->>'booked_amount' !~ '^(0|[1-9][0-9]{0,11})(\.[0-9]{1,2})?$' THEN RAISE EXCEPTION 'Accounts fields exceed limits';END IF;
 IF d->>'acceptance_date'<>'' AND ((d->>'acceptance_date')::date<(w.data->'confirmation'->>'confirmation_date')::date OR (d->>'acceptance_date')::date>(NEW.updated_at AT TIME ZONE 'Asia/Kolkata')::date) THEN RAISE EXCEPTION 'Acceptance follows engineer confirmation and cannot be future';END IF;
 IF TG_OP='INSERT' AND (NEW.version<>1 OR NEW.revision<>1) THEN RAISE EXCEPTION 'Accounts acceptance begins at version/revision one';END IF;
 IF TG_OP='UPDATE' THEN
 IF NEW.id<>OLD.id OR NEW.project_id<>OLD.project_id OR NEW.package_id<>OLD.package_id OR NEW.created_at<>OLD.created_at OR NEW.created_by_id IS DISTINCT FROM OLD.created_by_id OR NEW.version<>OLD.version+1 THEN RAISE EXCEPTION 'Accounts acceptance ownership/audit must be retained';END IF;
 IF NEW.revision=OLD.revision THEN
 IF OLD.status='accepted' OR NEW.source_snapshot IS DISTINCT FROM OLD.source_snapshot THEN RAISE EXCEPTION 'Accepted or obsolete Accounts evidence needs revision';END IF;
 ELSIF NEW.revision<>OLD.revision+1 OR NEW.status<>'pending' OR d IS DISTINCT FROM jsonb_build_object('status','pending','acceptance_date','','officer_name','','voucher_ref','','booked_amount','0','notes','') THEN RAISE EXCEPTION 'Accounts acceptance revision resets pending and retains prior evidence';END IF;
 END IF;
 RETURN NEW;END $_$;
