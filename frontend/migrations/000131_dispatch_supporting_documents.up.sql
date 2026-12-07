ALTER TABLE public.purchase_quality_events
    DROP CONSTRAINT purchase_quality_events_action_check,
    DROP CONSTRAINT purchase_quality_events_check,
    ADD CONSTRAINT purchase_quality_events_action_check
        CHECK (action IN ('record','verify','revoke','revise','upload','done')),
    ADD CONSTRAINT purchase_quality_events_check CHECK (
        (action IN ('revise','upload','done') AND certificate_code='')
        OR (action IN ('record','verify','revoke') AND certificate_code IN ('TC','TR','MTC','RTC','Warranty'))
    );

CREATE FUNCTION public.purchase_dispatch_support_ready(case_key uuid, snapshot jsonb, as_of date)
RETURNS boolean LANGUAGE sql STABLE AS $$
    SELECT CASE
        WHEN snapshot ? 'supporting_documents' THEN
            coalesce(jsonb_array_length(snapshot->'supporting_documents'->'files') > 0
                AND nullif(snapshot->'supporting_documents'->>'done_at','') IS NOT NULL
                AND nullif(snapshot->'supporting_documents'->>'done_by_id','') IS NOT NULL, false)
        ELSE
            (SELECT count(*) FROM public.purchase_quality_certificates WHERE case_id=case_key)=5
            AND NOT EXISTS (
                SELECT 1 FROM public.purchase_quality_certificates WHERE case_id=case_key
                    AND (NOT is_active OR NOT verified OR valid_until < as_of)
            )
    END;
$$;


CREATE OR REPLACE FUNCTION public.check_purchase_quality_write() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM purchase_quality_events WHERE subject_id=NEW.id AND after_snapshot=NEW.data AND created_by_id=NEW.updated_by_id AND created_at=NEW.updated_at AND (TG_OP='INSERT' AND action IN('record','upload') AND before_snapshot='null'::jsonb OR TG_OP='UPDATE' AND before_snapshot=OLD.data AND (NEW.revision=OLD.revision AND action IN('record','verify','revoke','upload','done') OR NEW.revision=OLD.revision+1 AND action IN('revise','upload')))) THEN RAISE EXCEPTION 'Quality mutation requires exact immutable audit';END IF;
 RETURN NEW;END $$;

CREATE OR REPLACE FUNCTION public.protect_purchase_quality_case() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ DECLARE r purchase_inspection_reports;i purchase_inspections;expected jsonb;support jsonb;prior jsonb;BEGIN
 SELECT * INTO r FROM purchase_inspection_reports WHERE id=NEW.report_id AND project_id=NEW.project_id AND package_id=NEW.package_id AND version=NEW.report_version AND status='issued' AND is_active;
 IF r.id IS NULL THEN RAISE EXCEPTION 'Quality requires its current issued inspection report';END IF;
 SELECT * INTO i FROM purchase_inspections WHERE id=r.inspection_id AND version=r.inspection_version AND status='cleared' AND is_active;
 IF i.id IS NULL OR NOT EXISTS(SELECT 1 FROM purchase_acceptances WHERE id=i.acceptance_id AND version=i.acceptance_version AND status='accepted' AND is_active) OR NOT EXISTS(SELECT 1 FROM purchase_technical_cases WHERE id=i.technical_id AND version=i.technical_version AND state IN('approved','approved_with_comments') AND is_active) THEN RAISE EXCEPTION 'Quality inspection source evidence is no longer current';END IF;
 expected=jsonb_build_object('project_id',NEW.project_id,'package_id',NEW.package_id,'report_id',r.id,'report_version',r.version,'report_revision',r.revision,'ir_number',r.data->'report'->>'ir_number','irn_number',r.data->'report'->>'irn_number','issue_date',r.data->'report'->>'issue_date','cleared_quantity',r.data->'report'->>'cleared_quantity','uom',r.data->'report'->>'uom','order_id',r.source_snapshot->>'order_id','order_version',r.source_snapshot->'order_version','number',r.source_snapshot->>'number','supplier_name',r.source_snapshot->>'supplier_name','description',r.source_snapshot->>'description','inspection_id',r.inspection_id,'inspection_version',r.inspection_version,'available',true,'blockers','[]'::jsonb);
 IF NEW.source_snapshot IS DISTINCT FROM expected THEN RAISE EXCEPTION 'Quality source must equal its current issued IRN';END IF;
 IF NEW.data->>'id' IS DISTINCT FROM NEW.id::text OR NEW.data->>'project_id' IS DISTINCT FROM NEW.project_id::text OR NEW.data->>'package_id' IS DISTINCT FROM NEW.package_id::text OR NEW.data->>'version' IS DISTINCT FROM NEW.version::text OR NEW.data->>'revision' IS DISTINCT FROM NEW.revision::text OR NEW.data->>'is_active' IS DISTINCT FROM NEW.is_active::text OR NEW.data->'source_snapshot' IS DISTINCT FROM NEW.source_snapshot OR (NEW.data->>'created_at')::timestamptz IS DISTINCT FROM NEW.created_at OR (NEW.data->>'updated_at')::timestamptz IS DISTINCT FROM NEW.updated_at OR nullif(NEW.data->>'created_by_id','')::uuid IS DISTINCT FROM NEW.created_by_id OR nullif(NEW.data->>'updated_by_id','')::uuid IS DISTINCT FROM NEW.updated_by_id THEN RAISE EXCEPTION 'Quality case projection mismatch';END IF;
 IF jsonb_typeof(NEW.data->'certificates') IS DISTINCT FROM 'array' OR jsonb_array_length(NEW.data->'certificates')<>5 OR (SELECT count(DISTINCT x->>'code') FROM jsonb_array_elements(NEW.data->'certificates') x WHERE x->>'code' IN('TC','TR','MTC','RTC','Warranty'))<>5 THEN RAISE EXCEPTION 'Retain all five required certificates';END IF;
 IF NEW.updated_by_id IS NULL OR NEW.created_by_id IS NULL THEN RAISE EXCEPTION 'Quality requires authenticated attribution';END IF;
 support=NEW.data->'supporting_documents';
 IF TG_OP='UPDATE' THEN prior=OLD.data->'supporting_documents';END IF;
 IF prior IS NOT NULL AND support IS NULL THEN RAISE EXCEPTION 'Supporting document history must be retained';END IF;
 IF support IS NOT NULL THEN
  IF jsonb_typeof(support->'files') IS DISTINCT FROM 'array' OR jsonb_array_length(support->'files') NOT BETWEEN 1 AND 100 THEN
   RAISE EXCEPTION 'Supporting documents require uploaded file evidence';
  END IF;
  IF (support->>'done_at') IS NULL THEN
   IF coalesce(support->>'done_by_id','')<>'' THEN RAISE EXCEPTION 'Pending supporting documents have no completion attribution';END IF;
   IF TG_OP='INSERT' OR prior IS NULL OR NEW.revision<>OLD.revision THEN
    IF jsonb_array_length(support->'files')<>1 THEN RAISE EXCEPTION 'A supporting document revision begins with one upload';END IF;
   ELSIF prior->>'done_at' IS NOT NULL OR jsonb_array_length(support->'files')<>jsonb_array_length(prior->'files')+1
     OR NOT (support->'files' @> prior->'files') THEN
    RAISE EXCEPTION 'A pending upload must retain previous files and append one item';
   END IF;
  ELSIF TG_OP<>'UPDATE' OR prior IS NULL OR prior->>'done_at' IS NOT NULL OR NEW.revision<>OLD.revision
   OR support->'files' IS DISTINCT FROM prior->'files' OR (support->>'done_at')::timestamptz IS DISTINCT FROM NEW.updated_at
   OR support->>'done_by_id' IS DISTINCT FROM NEW.updated_by_id::text THEN
   RAISE EXCEPTION 'Done requires the existing uploaded documents and authenticated completion';
  END IF;
 END IF;

 IF TG_OP='INSERT' AND (NEW.version<>1 OR NEW.revision<>1) THEN RAISE EXCEPTION 'Quality begins at version and revision one';END IF;
 IF TG_OP='UPDATE' THEN
  IF NEW.id<>OLD.id OR NEW.project_id<>OLD.project_id OR NEW.package_id<>OLD.package_id OR NEW.created_at<>OLD.created_at OR NEW.created_by_id IS DISTINCT FROM OLD.created_by_id OR NEW.version<>OLD.version+1 THEN RAISE EXCEPTION 'Quality ownership and audit must be retained';END IF;
  IF NEW.revision=OLD.revision THEN
   IF NEW.source_snapshot IS DISTINCT FROM OLD.source_snapshot THEN RAISE EXCEPTION 'Obsolete quality source requires a revision';END IF;
  ELSIF NEW.revision<>OLD.revision+1 OR NEW.source_snapshot=OLD.source_snapshot OR EXISTS(SELECT 1 FROM jsonb_array_elements(NEW.data->'certificates') x WHERE (x->>'verified')::boolean OR x->'verified_at'<>'null'::jsonb OR x->>'verified_by_id'<>'') THEN RAISE EXCEPTION 'Quality revision resets all attestations and retains history';END IF;
 END IF;
 RETURN NEW;END $$;

CREATE OR REPLACE FUNCTION public.protect_purchase_client_clearance() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ DECLARE q purchase_quality_cases;r purchase_inspection_reports;i purchase_inspections;d jsonb;expected jsonb;BEGIN
 SELECT * INTO q FROM purchase_quality_cases WHERE id=NEW.quality_id AND project_id=NEW.project_id AND package_id=NEW.package_id AND version=NEW.quality_version AND is_active;
 IF q.id IS NULL THEN RAISE EXCEPTION 'Client clearance requires current quality evidence';END IF;
 IF NOT public.purchase_dispatch_support_ready(q.id, q.data, (NEW.updated_at AT TIME ZONE 'Asia/Kolkata')::date) THEN RAISE EXCEPTION 'Complete supporting documents before client clearance';END IF;
 SELECT * INTO r FROM purchase_inspection_reports WHERE id=q.report_id AND version=q.report_version AND status='issued' AND is_active;
 IF r.id IS NULL THEN RAISE EXCEPTION 'Client clearance needs the current issued IRN';END IF;
 SELECT * INTO i FROM purchase_inspections WHERE id=r.inspection_id AND version=r.inspection_version AND status='cleared' AND is_active;
 IF i.id IS NULL OR NOT EXISTS(SELECT 1 FROM purchase_acceptances WHERE id=i.acceptance_id AND version=i.acceptance_version AND status='accepted' AND is_active) OR NOT EXISTS(SELECT 1 FROM purchase_technical_cases WHERE id=i.technical_id AND version=i.technical_version AND state IN('approved','approved_with_comments') AND is_active) THEN RAISE EXCEPTION 'Client clearance source evidence is no longer current';END IF;
 expected=q.source_snapshot||jsonb_build_object('quality_id',q.id,'quality_version',q.version,'quality_revision',q.revision);
 IF NEW.source_snapshot IS DISTINCT FROM expected THEN RAISE EXCEPTION 'Client clearance source must equal its current eligible quality and IRN';END IF;
 IF NEW.data->>'id' IS DISTINCT FROM NEW.id::text OR NEW.data->>'project_id' IS DISTINCT FROM NEW.project_id::text OR NEW.data->>'package_id' IS DISTINCT FROM NEW.package_id::text OR NEW.data->>'version' IS DISTINCT FROM NEW.version::text OR NEW.data->>'revision' IS DISTINCT FROM NEW.revision::text OR NEW.data->>'is_active' IS DISTINCT FROM NEW.is_active::text OR NEW.data->'source_snapshot' IS DISTINCT FROM NEW.source_snapshot OR NEW.data->'clearance'->>'status' IS DISTINCT FROM NEW.status OR (NEW.data->>'created_at')::timestamptz IS DISTINCT FROM NEW.created_at OR (NEW.data->>'updated_at')::timestamptz IS DISTINCT FROM NEW.updated_at OR nullif(NEW.data->>'created_by_id','')::uuid IS DISTINCT FROM NEW.created_by_id OR nullif(NEW.data->>'updated_by_id','')::uuid IS DISTINCT FROM NEW.updated_by_id THEN RAISE EXCEPTION 'Client clearance projection mismatch';END IF;
 IF NEW.updated_by_id IS NULL OR NEW.created_by_id IS NULL THEN RAISE EXCEPTION 'Use authenticated client-clearance attribution';END IF;
 d=NEW.data->'clearance';
 IF NEW.status='cleared' AND (length(trim(coalesce(d->>'mdcc_ref','')))=0 OR coalesce(d->>'clearance_date','')='') THEN RAISE EXCEPTION 'Cleared MDCC needs reference and actual clearance date';END IF;
 IF length(coalesce(d->>'mdcc_ref',''))>200 OR length(coalesce(d->>'cleared_by_authority',''))>300 OR length(coalesce(d->>'remarks',''))>4000 OR length(coalesce(d->>'file_name',''))>500 THEN RAISE EXCEPTION 'Client clearance fields exceed limits';END IF;
 IF coalesce(d->>'clearance_date','')<>'' AND ((d->>'clearance_date')::date<(r.data->'report'->>'issue_date')::date OR (d->>'clearance_date')::date>(NEW.updated_at AT TIME ZONE 'Asia/Kolkata')::date) THEN RAISE EXCEPTION 'Client clearance date follows issued IRN and cannot be future';END IF;
 IF TG_OP='INSERT' AND (NEW.version<>1 OR NEW.revision<>1) THEN RAISE EXCEPTION 'Client clearance begins at version/revision one';END IF;
 IF TG_OP='UPDATE' THEN
 IF NEW.id<>OLD.id OR NEW.project_id<>OLD.project_id OR NEW.package_id<>OLD.package_id OR NEW.created_at<>OLD.created_at OR NEW.created_by_id IS DISTINCT FROM OLD.created_by_id OR NEW.version<>OLD.version+1 THEN RAISE EXCEPTION 'Client clearance ownership/audit must be retained';END IF;
 IF NEW.revision=OLD.revision THEN
 IF OLD.status='cleared' OR NEW.source_snapshot IS DISTINCT FROM OLD.source_snapshot THEN RAISE EXCEPTION 'Cleared or obsolete MDCC requires revision';END IF;
 ELSIF NEW.revision<>OLD.revision+1 OR NEW.status<>'pending' OR d IS DISTINCT FROM jsonb_build_object('status','pending','mdcc_ref','','clearance_date','','cleared_by_authority','','remarks','','file_name','') THEN RAISE EXCEPTION 'MDCC revision resets clearance and retains prior evidence';END IF;
 END IF;
 RETURN NEW;END $$;

CREATE OR REPLACE FUNCTION public.protect_purchase_dispatch() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ DECLARE c purchase_client_clearances;q purchase_quality_cases;r purchase_inspection_reports;i purchase_inspections;d jsonb;expected jsonb;BEGIN
 SELECT * INTO c FROM purchase_client_clearances WHERE id=NEW.clearance_id AND project_id=NEW.project_id AND package_id=NEW.package_id AND version=NEW.clearance_version AND status='cleared' AND is_active;
 IF c.id IS NULL THEN RAISE EXCEPTION 'Dispatch needs its current cleared client MDCC';END IF;
 SELECT * INTO q FROM purchase_quality_cases WHERE id=c.quality_id AND version=c.quality_version AND is_active;
 IF q.id IS NULL OR NOT public.purchase_dispatch_support_ready(q.id, q.data, (NEW.updated_at AT TIME ZONE 'Asia/Kolkata')::date) THEN RAISE EXCEPTION 'Dispatch requires current verified quality';END IF;
 SELECT * INTO r FROM purchase_inspection_reports WHERE id=q.report_id AND version=q.report_version AND status='issued' AND is_active;
 IF r.id IS NULL THEN RAISE EXCEPTION 'Dispatch needs current issued IRN';END IF;
 SELECT * INTO i FROM purchase_inspections WHERE id=r.inspection_id AND version=r.inspection_version AND status='cleared' AND is_active;
 IF i.id IS NULL OR NOT EXISTS(SELECT 1 FROM purchase_acceptances WHERE id=i.acceptance_id AND version=i.acceptance_version AND status='accepted' AND is_active) OR NOT EXISTS(SELECT 1 FROM purchase_technical_cases WHERE id=i.technical_id AND version=i.technical_version AND state IN('approved','approved_with_comments') AND is_active) THEN RAISE EXCEPTION 'Dispatch source evidence is no longer current';END IF;
 expected=c.source_snapshot||jsonb_build_object('clearance_id',c.id,'clearance_version',c.version,'clearance_revision',c.revision,'mdcc_ref',c.data->'clearance'->>'mdcc_ref','clearance_date',c.data->'clearance'->>'clearance_date');
 IF NEW.source_snapshot IS DISTINCT FROM expected THEN RAISE EXCEPTION 'Dispatch source must equal its current client clearance';END IF;
 IF NEW.data->>'id' IS DISTINCT FROM NEW.id::text OR NEW.data->>'project_id' IS DISTINCT FROM NEW.project_id::text OR NEW.data->>'package_id' IS DISTINCT FROM NEW.package_id::text OR NEW.data->>'version' IS DISTINCT FROM NEW.version::text OR NEW.data->>'revision' IS DISTINCT FROM NEW.revision::text OR NEW.data->>'is_active' IS DISTINCT FROM NEW.is_active::text OR NEW.data->'source_snapshot' IS DISTINCT FROM NEW.source_snapshot OR NEW.data->'dispatch'->>'status' IS DISTINCT FROM NEW.status OR (NEW.data->>'created_at')::timestamptz IS DISTINCT FROM NEW.created_at OR (NEW.data->>'updated_at')::timestamptz IS DISTINCT FROM NEW.updated_at OR nullif(NEW.data->>'created_by_id','')::uuid IS DISTINCT FROM NEW.created_by_id OR nullif(NEW.data->>'updated_by_id','')::uuid IS DISTINCT FROM NEW.updated_by_id THEN RAISE EXCEPTION 'Dispatch projection mismatch';END IF;
 IF NEW.created_by_id IS NULL OR NEW.updated_by_id IS NULL THEN RAISE EXCEPTION 'Use authenticated dispatch attribution';END IF;
 d=NEW.data->'dispatch';
 IF NEW.status='dispatched' AND (length(trim(coalesce(d->>'transporter_name','')))=0 OR length(trim(coalesce(d->>'lr_number','')))=0 OR coalesce(d->>'dispatch_date','')='') THEN RAISE EXCEPTION 'Dispatched needs transporter, LR and actual date';END IF;
 IF length(coalesce(d->>'transporter_name',''))>300 OR length(coalesce(d->>'lr_number',''))>200 OR length(coalesce(d->>'vehicle_number',''))>100 OR length(coalesce(d->>'eway_bill_number',''))>200 OR length(coalesce(d->>'invoice_number',''))>200 OR length(coalesce(d->>'driver_contact',''))>100 OR length(coalesce(d->>'file_name',''))>500 THEN RAISE EXCEPTION 'Dispatch fields exceed limits';END IF;
 IF coalesce(d->>'dispatch_date','')<>'' AND ((d->>'dispatch_date')::date<(c.data->'clearance'->>'clearance_date')::date OR (d->>'dispatch_date')::date>(NEW.updated_at AT TIME ZONE 'Asia/Kolkata')::date) THEN RAISE EXCEPTION 'Dispatch date follows client clearance and cannot be future';END IF;
 IF coalesce(d->>'lr_date','')<>'' AND (d->>'lr_date')::date>(NEW.updated_at AT TIME ZONE 'Asia/Kolkata')::date OR coalesce(d->>'invoice_date','')<>'' AND (d->>'invoice_date')::date>(NEW.updated_at AT TIME ZONE 'Asia/Kolkata')::date THEN RAISE EXCEPTION 'Use nonfuture actual logistics document dates';END IF;
 IF coalesce(d->>'eway_bill_valid_until','')<>'' THEN PERFORM (d->>'eway_bill_valid_until')::date;END IF;
 IF TG_OP='INSERT' AND (NEW.version<>1 OR NEW.revision<>1) THEN RAISE EXCEPTION 'Dispatch begins at version/revision one';END IF;
 IF TG_OP='UPDATE' THEN
 IF NEW.id<>OLD.id OR NEW.project_id<>OLD.project_id OR NEW.package_id<>OLD.package_id OR NEW.created_at<>OLD.created_at OR NEW.created_by_id IS DISTINCT FROM OLD.created_by_id OR NEW.version<>OLD.version+1 THEN RAISE EXCEPTION 'Dispatch ownership/audit must be retained';END IF;
 IF NEW.revision=OLD.revision THEN
 IF OLD.status='dispatched' OR NEW.source_snapshot IS DISTINCT FROM OLD.source_snapshot THEN RAISE EXCEPTION 'Dispatched or obsolete logistics needs revision';END IF;
 ELSIF NEW.revision<>OLD.revision+1 OR NEW.status<>'pending' OR d IS DISTINCT FROM jsonb_build_object('status','pending','dispatch_date','','transporter_name','','lr_number','','lr_date','','vehicle_number','','eway_bill_number','','eway_bill_valid_until','','invoice_number','','invoice_date','','driver_contact','','file_name','') THEN RAISE EXCEPTION 'Dispatch revision resets pending and retains prior evidence';END IF;
 END IF;
 RETURN NEW;END $$;

CREATE OR REPLACE FUNCTION public.protect_purchase_site_receipts() RETURNS trigger
    LANGUAGE plpgsql
    AS $_$ DECLARE x purchase_dispatches;c purchase_client_clearances;q purchase_quality_cases;r purchase_inspection_reports;i purchase_inspections;d jsonb;expected jsonb;BEGIN
 SELECT * INTO x FROM purchase_dispatches WHERE id=NEW.dispatch_id AND project_id=NEW.project_id AND package_id=NEW.package_id AND version=NEW.dispatch_version AND status='dispatched' AND is_active;
 IF x.id IS NULL THEN RAISE EXCEPTION 'Site receipt needs its current dispatched material';END IF;
 SELECT * INTO c FROM purchase_client_clearances WHERE id=x.clearance_id AND project_id=NEW.project_id AND package_id=NEW.package_id AND version=x.clearance_version AND status='cleared' AND is_active;
 IF c.id IS NULL THEN RAISE EXCEPTION 'Site receipt needs its current cleared client MDCC';END IF;
 SELECT * INTO q FROM purchase_quality_cases WHERE id=c.quality_id AND version=c.quality_version AND is_active;
 IF q.id IS NULL OR NOT public.purchase_dispatch_support_ready(q.id, q.data, (NEW.updated_at AT TIME ZONE 'Asia/Kolkata')::date) THEN RAISE EXCEPTION 'Site receipt requires current verified quality';END IF;
 SELECT * INTO r FROM purchase_inspection_reports WHERE id=q.report_id AND version=q.report_version AND status='issued' AND is_active;
 IF r.id IS NULL THEN RAISE EXCEPTION 'Site receipt needs current issued IRN';END IF;
 SELECT * INTO i FROM purchase_inspections WHERE id=r.inspection_id AND version=r.inspection_version AND status='cleared' AND is_active;
 IF i.id IS NULL OR NOT EXISTS(SELECT 1 FROM purchase_acceptances WHERE id=i.acceptance_id AND version=i.acceptance_version AND status='accepted' AND is_active) OR NOT EXISTS(SELECT 1 FROM purchase_technical_cases WHERE id=i.technical_id AND version=i.technical_version AND state IN('approved','approved_with_comments') AND is_active) THEN RAISE EXCEPTION 'Site receipt source evidence is no longer current';END IF;
 expected=x.source_snapshot||jsonb_build_object('dispatch_id',x.id,'dispatch_version',x.version,'dispatch_revision',x.revision,'dispatch_date',x.data->'dispatch'->>'dispatch_date','lr_number',x.data->'dispatch'->>'lr_number','transporter_name',x.data->'dispatch'->>'transporter_name');
 IF NEW.source_snapshot IS DISTINCT FROM expected THEN RAISE EXCEPTION 'Site receipt source must equal its current dispatch';END IF;
 IF NEW.data->>'id' IS DISTINCT FROM NEW.id::text OR NEW.data->>'project_id' IS DISTINCT FROM NEW.project_id::text OR NEW.data->>'package_id' IS DISTINCT FROM NEW.package_id::text OR NEW.data->>'version' IS DISTINCT FROM NEW.version::text OR NEW.data->>'revision' IS DISTINCT FROM NEW.revision::text OR NEW.data->>'is_active' IS DISTINCT FROM NEW.is_active::text OR NEW.data->'source_snapshot' IS DISTINCT FROM NEW.source_snapshot OR NEW.data->'receipt'->>'status' IS DISTINCT FROM NEW.status OR (NEW.data->>'created_at')::timestamptz IS DISTINCT FROM NEW.created_at OR (NEW.data->>'updated_at')::timestamptz IS DISTINCT FROM NEW.updated_at OR nullif(NEW.data->>'created_by_id','')::uuid IS DISTINCT FROM NEW.created_by_id OR nullif(NEW.data->>'updated_by_id','')::uuid IS DISTINCT FROM NEW.updated_by_id THEN RAISE EXCEPTION 'Site receipt projection mismatch';END IF;
 IF NEW.created_by_id IS NULL OR NEW.updated_by_id IS NULL THEN RAISE EXCEPTION 'Use authenticated receiving attribution';END IF;
 d=NEW.data->'receipt';
 IF NEW.status='delivered_at_site' AND (length(trim(coalesce(d->>'receiving_officer','')))=0 OR coalesce(d->>'arrival_date','')='') THEN RAISE EXCEPTION 'Delivered receipt needs arrival date and receiving officer';END IF;
 IF coalesce(d->>'packages_condition','') NOT IN('not_checked','intact','minor_damage','quarantine') OR jsonb_typeof(d->'packages_received') IS DISTINCT FROM 'number' OR (d->>'packages_received') !~ '^(0|[1-9][0-9]*)$' OR (d->>'packages_received')::numeric>2147483647 THEN RAISE EXCEPTION 'Use actual nonnegative bounded package count and condition';END IF;
 IF length(coalesce(d->>'receiving_officer',''))>300 OR length(coalesce(d->>'transit_damage_notes',''))>4000 OR length(coalesce(d->>'gate_entry_ref',''))>200 THEN RAISE EXCEPTION 'Site receipt fields exceed limits';END IF;
 IF coalesce(d->>'arrival_date','')<>'' AND ((d->>'arrival_date')::date<(x.data->'dispatch'->>'dispatch_date')::date OR (d->>'arrival_date')::date>(NEW.updated_at AT TIME ZONE 'Asia/Kolkata')::date) THEN RAISE EXCEPTION 'Arrival follows actual dispatch and cannot be future';END IF;
 IF TG_OP='INSERT' AND (NEW.version<>1 OR NEW.revision<>1) THEN RAISE EXCEPTION 'Site receipt begins at version/revision one';END IF;
 IF TG_OP='UPDATE' THEN
 IF NEW.id<>OLD.id OR NEW.project_id<>OLD.project_id OR NEW.package_id<>OLD.package_id OR NEW.created_at<>OLD.created_at OR NEW.created_by_id IS DISTINCT FROM OLD.created_by_id OR NEW.version<>OLD.version+1 THEN RAISE EXCEPTION 'Site receipt ownership/audit must be retained';END IF;
 IF NEW.revision=OLD.revision THEN
 IF OLD.status='delivered_at_site' OR NEW.source_snapshot IS DISTINCT FROM OLD.source_snapshot THEN RAISE EXCEPTION 'Delivered or obsolete site receipt needs revision';END IF;
 ELSIF NEW.revision<>OLD.revision+1 OR NEW.status<>'pending' OR d IS DISTINCT FROM jsonb_build_object('status','pending','arrival_date','','receiving_officer','','packages_received',0,'packages_condition','not_checked','transit_damage_notes','','gate_entry_ref','') THEN RAISE EXCEPTION 'Site receipt revision resets pending and retains prior evidence';END IF;
 END IF;
 RETURN NEW;END $_$;

CREATE OR REPLACE FUNCTION public.protect_purchase_grns() RETURNS trigger
    LANGUAGE plpgsql
    AS $_$ DECLARE y purchase_site_receipts;x purchase_dispatches;c purchase_client_clearances;q purchase_quality_cases;r purchase_inspection_reports;i purchase_inspections;d jsonb;expected jsonb;BEGIN
 SELECT * INTO y FROM purchase_site_receipts WHERE id=NEW.receipt_id AND project_id=NEW.project_id AND package_id=NEW.package_id AND version=NEW.receipt_version AND status='delivered_at_site' AND is_active;
 IF y.id IS NULL THEN RAISE EXCEPTION 'GRN needs its current delivered GRN';END IF;
 SELECT * INTO x FROM purchase_dispatches WHERE id=y.dispatch_id AND project_id=NEW.project_id AND package_id=NEW.package_id AND version=y.dispatch_version AND status='dispatched' AND is_active;
 IF x.id IS NULL THEN RAISE EXCEPTION 'GRN needs its current dispatched material';END IF;
 SELECT * INTO c FROM purchase_client_clearances WHERE id=x.clearance_id AND project_id=NEW.project_id AND package_id=NEW.package_id AND version=x.clearance_version AND status='cleared' AND is_active;
 IF c.id IS NULL THEN RAISE EXCEPTION 'GRN needs its current cleared client MDCC';END IF;
 SELECT * INTO q FROM purchase_quality_cases WHERE id=c.quality_id AND version=c.quality_version AND is_active;
 IF q.id IS NULL OR NOT public.purchase_dispatch_support_ready(q.id, q.data, (NEW.updated_at AT TIME ZONE 'Asia/Kolkata')::date) THEN RAISE EXCEPTION 'GRN requires current verified quality';END IF;
 SELECT * INTO r FROM purchase_inspection_reports WHERE id=q.report_id AND version=q.report_version AND status='issued' AND is_active;
 IF r.id IS NULL THEN RAISE EXCEPTION 'GRN needs current issued IRN';END IF;
 SELECT * INTO i FROM purchase_inspections WHERE id=r.inspection_id AND version=r.inspection_version AND status='cleared' AND is_active;
 IF i.id IS NULL OR NOT EXISTS(SELECT 1 FROM purchase_acceptances WHERE id=i.acceptance_id AND version=i.acceptance_version AND status='accepted' AND is_active) OR NOT EXISTS(SELECT 1 FROM purchase_technical_cases WHERE id=i.technical_id AND version=i.technical_version AND state IN('approved','approved_with_comments') AND is_active) THEN RAISE EXCEPTION 'GRN source evidence is no longer current';END IF;
 expected=y.source_snapshot||jsonb_build_object('receipt_id',y.id,'receipt_version',y.version,'receipt_revision',y.revision,'arrival_date',y.data->'receipt'->>'arrival_date','receiving_officer',y.data->'receipt'->>'receiving_officer','packages_received',y.data->'receipt'->'packages_received','packages_condition',y.data->'receipt'->>'packages_condition','transit_damage_notes',y.data->'receipt'->>'transit_damage_notes','gate_entry_ref',y.data->'receipt'->>'gate_entry_ref');
 IF NEW.source_snapshot IS DISTINCT FROM expected THEN RAISE EXCEPTION 'GRN source must equal its current site receipt';END IF;
 IF NEW.data->>'id' IS DISTINCT FROM NEW.id::text OR NEW.data->>'project_id' IS DISTINCT FROM NEW.project_id::text OR NEW.data->>'package_id' IS DISTINCT FROM NEW.package_id::text OR NEW.data->>'version' IS DISTINCT FROM NEW.version::text OR NEW.data->>'revision' IS DISTINCT FROM NEW.revision::text OR NEW.data->>'is_active' IS DISTINCT FROM NEW.is_active::text OR NEW.data->'source_snapshot' IS DISTINCT FROM NEW.source_snapshot OR NEW.data->'grn'->>'status' IS DISTINCT FROM NEW.status OR (NEW.data->>'created_at')::timestamptz IS DISTINCT FROM NEW.created_at OR (NEW.data->>'updated_at')::timestamptz IS DISTINCT FROM NEW.updated_at OR nullif(NEW.data->>'created_by_id','')::uuid IS DISTINCT FROM NEW.created_by_id OR nullif(NEW.data->>'updated_by_id','')::uuid IS DISTINCT FROM NEW.updated_by_id THEN RAISE EXCEPTION 'GRN projection mismatch';END IF;
 IF NEW.created_by_id IS NULL OR NEW.updated_by_id IS NULL THEN RAISE EXCEPTION 'Use authenticated receiving attribution';END IF;
 d=NEW.data->'grn';
 IF NEW.status='issued' AND (length(trim(coalesce(d->>'grn_number','')))=0 OR coalesce(d->>'grn_date','')='') THEN RAISE EXCEPTION 'Issued GRN needs number and actual date';END IF;
 IF d->>'uom' IS DISTINCT FROM NEW.source_snapshot->>'uom' THEN RAISE EXCEPTION 'GRN uses inherited material unit';END IF;
 IF jsonb_typeof(d->'received_qty') IS DISTINCT FROM 'string' OR jsonb_typeof(d->'accepted_qty') IS DISTINCT FROM 'string' OR jsonb_typeof(d->'rejected_qty') IS DISTINCT FROM 'string' OR coalesce(d->>'received_qty','') !~ '^(0|[1-9][0-9]{0,11})(\.[0-9]{1,6})?$' OR coalesce(d->>'accepted_qty','') !~ '^(0|[1-9][0-9]{0,11})(\.[0-9]{1,6})?$' OR coalesce(d->>'rejected_qty','') !~ '^(0|[1-9][0-9]{0,11})(\.[0-9]{1,6})?$' THEN RAISE EXCEPTION 'Use exact nonnegative GRN decimal quantities';END IF;
 IF NEW.status='issued' AND ((d->>'received_qty')::numeric<=0 OR (d->>'received_qty')::numeric>(NEW.source_snapshot->>'cleared_quantity')::numeric OR (d->>'accepted_qty')::numeric+(d->>'rejected_qty')::numeric>(d->>'received_qty')::numeric) THEN RAISE EXCEPTION 'Issued GRN breakdown must fit actual received and cleared allowance';END IF;
 IF length(coalesce(d->>'grn_number',''))>200 OR length(coalesce(d->>'store_keeper_name',''))>300 OR length(coalesce(d->>'remarks',''))>4000 OR length(coalesce(d->>'warranty_ref',''))>200 OR length(coalesce(d->>'file_name',''))>500 THEN RAISE EXCEPTION 'GRN fields exceed limits';END IF;
 IF coalesce(d->>'grn_date','')<>'' AND ((d->>'grn_date')::date<(y.data->'receipt'->>'arrival_date')::date OR (d->>'grn_date')::date>(NEW.updated_at AT TIME ZONE 'Asia/Kolkata')::date) THEN RAISE EXCEPTION 'GRN follows actual arrival and cannot be future';END IF;
 IF coalesce(d->>'warranty_valid_until','')<>'' THEN PERFORM (d->>'warranty_valid_until')::date;END IF;
 IF TG_OP='INSERT' AND (NEW.version<>1 OR NEW.revision<>1) THEN RAISE EXCEPTION 'GRN begins at version/revision one';END IF;
 IF TG_OP='UPDATE' THEN
 IF NEW.id<>OLD.id OR NEW.project_id<>OLD.project_id OR NEW.package_id<>OLD.package_id OR NEW.created_at<>OLD.created_at OR NEW.created_by_id IS DISTINCT FROM OLD.created_by_id OR NEW.version<>OLD.version+1 THEN RAISE EXCEPTION 'GRN ownership/audit must be retained';END IF;
 IF NEW.revision=OLD.revision THEN
 IF OLD.status='issued' OR NEW.source_snapshot IS DISTINCT FROM OLD.source_snapshot THEN RAISE EXCEPTION 'Issued or obsolete GRN needs revision';END IF;
 ELSIF NEW.revision<>OLD.revision+1 OR NEW.status<>'pending' OR d IS DISTINCT FROM jsonb_build_object('status','pending','grn_number','','grn_date','','received_qty','0','accepted_qty','0','rejected_qty','0','uom',NEW.source_snapshot->>'uom','store_keeper_name','','remarks','','warranty_ref','','warranty_valid_until','','file_name','') THEN RAISE EXCEPTION 'GRN revision resets pending and retains prior evidence';END IF;
 END IF;
 RETURN NEW;END $_$;

CREATE OR REPLACE FUNCTION public.protect_purchase_engineer_confirmations() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ DECLARE z purchase_grns;y purchase_site_receipts;x purchase_dispatches;c purchase_client_clearances;q purchase_quality_cases;r purchase_inspection_reports;i purchase_inspections;d jsonb;expected jsonb;BEGIN
 SELECT * INTO z FROM purchase_grns WHERE id=NEW.grn_id AND project_id=NEW.project_id AND package_id=NEW.package_id AND version=NEW.grn_version AND status='issued' AND is_active;
 IF z.id IS NULL THEN RAISE EXCEPTION 'Engineer confirmation needs its current issued GRN';END IF;
 SELECT * INTO y FROM purchase_site_receipts WHERE id=z.receipt_id AND project_id=NEW.project_id AND package_id=NEW.package_id AND version=z.receipt_version AND status='delivered_at_site' AND is_active;
 IF y.id IS NULL THEN RAISE EXCEPTION 'Engineer confirmation needs the current delivered site receipt';END IF;
 SELECT * INTO x FROM purchase_dispatches WHERE id=y.dispatch_id AND project_id=NEW.project_id AND package_id=NEW.package_id AND version=y.dispatch_version AND status='dispatched' AND is_active;
 IF x.id IS NULL THEN RAISE EXCEPTION 'GRN needs its current dispatched material';END IF;
 SELECT * INTO c FROM purchase_client_clearances WHERE id=x.clearance_id AND project_id=NEW.project_id AND package_id=NEW.package_id AND version=x.clearance_version AND status='cleared' AND is_active;
 IF c.id IS NULL THEN RAISE EXCEPTION 'GRN needs its current cleared client MDCC';END IF;
 SELECT * INTO q FROM purchase_quality_cases WHERE id=c.quality_id AND version=c.quality_version AND is_active;
 IF q.id IS NULL OR NOT public.purchase_dispatch_support_ready(q.id, q.data, (NEW.updated_at AT TIME ZONE 'Asia/Kolkata')::date) THEN RAISE EXCEPTION 'GRN requires current verified quality';END IF;
 SELECT * INTO r FROM purchase_inspection_reports WHERE id=q.report_id AND version=q.report_version AND status='issued' AND is_active;
 IF r.id IS NULL THEN RAISE EXCEPTION 'GRN needs current issued IRN';END IF;
 SELECT * INTO i FROM purchase_inspections WHERE id=r.inspection_id AND version=r.inspection_version AND status='cleared' AND is_active;
 IF i.id IS NULL OR NOT EXISTS(SELECT 1 FROM purchase_acceptances WHERE id=i.acceptance_id AND version=i.acceptance_version AND status='accepted' AND is_active) OR NOT EXISTS(SELECT 1 FROM purchase_technical_cases WHERE id=i.technical_id AND version=i.technical_version AND state IN('approved','approved_with_comments') AND is_active) THEN RAISE EXCEPTION 'GRN source evidence is no longer current';END IF;
 expected=z.source_snapshot||jsonb_build_object('grn_id',z.id,'grn_version',z.version,'grn_revision',z.revision,'grn_number',z.data->'grn'->>'grn_number','grn_date',z.data->'grn'->>'grn_date','received_qty',z.data->'grn'->>'received_qty','accepted_qty',z.data->'grn'->>'accepted_qty','rejected_qty',z.data->'grn'->>'rejected_qty','warranty_ref',z.data->'grn'->>'warranty_ref','warranty_valid_until',z.data->'grn'->>'warranty_valid_until');
 IF NEW.source_snapshot IS DISTINCT FROM expected THEN RAISE EXCEPTION 'Engineer confirmation source must equal its current issued GRN';END IF;
 IF NEW.data->>'id' IS DISTINCT FROM NEW.id::text OR NEW.data->>'project_id' IS DISTINCT FROM NEW.project_id::text OR NEW.data->>'package_id' IS DISTINCT FROM NEW.package_id::text OR NEW.data->>'version' IS DISTINCT FROM NEW.version::text OR NEW.data->>'revision' IS DISTINCT FROM NEW.revision::text OR NEW.data->>'is_active' IS DISTINCT FROM NEW.is_active::text OR NEW.data->'source_snapshot' IS DISTINCT FROM NEW.source_snapshot OR NEW.data->'confirmation'->>'status' IS DISTINCT FROM NEW.status OR (NEW.data->>'created_at')::timestamptz IS DISTINCT FROM NEW.created_at OR (NEW.data->>'updated_at')::timestamptz IS DISTINCT FROM NEW.updated_at OR nullif(NEW.data->>'created_by_id','')::uuid IS DISTINCT FROM NEW.created_by_id OR nullif(NEW.data->>'updated_by_id','')::uuid IS DISTINCT FROM NEW.updated_by_id THEN RAISE EXCEPTION 'Engineer confirmation projection mismatch';END IF;
 IF NEW.created_by_id IS NULL OR NEW.updated_by_id IS NULL THEN RAISE EXCEPTION 'Use authenticated engineer confirmation attribution';END IF;
 d=NEW.data->'confirmation';
 IF NEW.status='confirmed' AND (length(trim(coalesce(d->>'engineer_name','')))=0 OR coalesce(d->>'confirmation_date','')='') THEN RAISE EXCEPTION 'Confirmed needs actual engineer and date';END IF;
 IF length(coalesce(d->>'engineer_name',''))>300 OR length(coalesce(d->>'designation',''))>200 OR length(coalesce(d->>'mbook_ref',''))>200 OR length(coalesce(d->>'work_package_ref',''))>200 OR length(coalesce(d->>'remarks',''))>4000 THEN RAISE EXCEPTION 'Engineer confirmation fields exceed limits';END IF;
 IF coalesce(d->>'confirmation_date','')<>'' AND ((d->>'confirmation_date')::date<(z.data->'grn'->>'grn_date')::date OR (d->>'confirmation_date')::date>(NEW.updated_at AT TIME ZONE 'Asia/Kolkata')::date) THEN RAISE EXCEPTION 'Confirmation follows actual GRN and cannot be future';END IF;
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
    AS $_$ DECLARE w purchase_engineer_confirmations;o purchase_orders;z purchase_grns;y purchase_site_receipts;x purchase_dispatches;c purchase_client_clearances;q purchase_quality_cases;r purchase_inspection_reports;i purchase_inspections;d jsonb;expected jsonb;BEGIN
 SELECT * INTO w FROM purchase_engineer_confirmations WHERE id=NEW.engineer_id AND project_id=NEW.project_id AND package_id=NEW.package_id AND version=NEW.engineer_version AND status='confirmed' AND is_active;
 IF w.id IS NULL THEN RAISE EXCEPTION 'Accounts acceptance needs current confirmed engineer evidence';END IF;
 SELECT * INTO z FROM purchase_grns WHERE id=w.grn_id AND project_id=NEW.project_id AND package_id=NEW.package_id AND version=w.grn_version AND status='issued' AND is_active;
 IF z.id IS NULL THEN RAISE EXCEPTION 'Accounts acceptance needs current issued GRN';END IF;
 SELECT * INTO o FROM purchase_orders WHERE id=(w.source_snapshot->>'order_id')::uuid AND project_id=NEW.project_id AND package_id=NEW.package_id AND version=(w.source_snapshot->>'order_version')::integer AND state='released' AND is_active;
 IF o.id IS NULL THEN RAISE EXCEPTION 'Accounts acceptance needs its actual released PO';END IF;
 SELECT * INTO y FROM purchase_site_receipts WHERE id=z.receipt_id AND project_id=NEW.project_id AND package_id=NEW.package_id AND version=z.receipt_version AND status='delivered_at_site' AND is_active;
 IF y.id IS NULL THEN RAISE EXCEPTION 'Accounts acceptance needs the current delivered site receipt';END IF;
 SELECT * INTO x FROM purchase_dispatches WHERE id=y.dispatch_id AND project_id=NEW.project_id AND package_id=NEW.package_id AND version=y.dispatch_version AND status='dispatched' AND is_active;
 IF x.id IS NULL THEN RAISE EXCEPTION 'GRN needs its current dispatched material';END IF;
 SELECT * INTO c FROM purchase_client_clearances WHERE id=x.clearance_id AND project_id=NEW.project_id AND package_id=NEW.package_id AND version=x.clearance_version AND status='cleared' AND is_active;
 IF c.id IS NULL THEN RAISE EXCEPTION 'GRN needs its current cleared client MDCC';END IF;
 SELECT * INTO q FROM purchase_quality_cases WHERE id=c.quality_id AND version=c.quality_version AND is_active;
 IF q.id IS NULL OR NOT public.purchase_dispatch_support_ready(q.id, q.data, (NEW.updated_at AT TIME ZONE 'Asia/Kolkata')::date) THEN RAISE EXCEPTION 'GRN requires current verified quality';END IF;
 SELECT * INTO r FROM purchase_inspection_reports WHERE id=q.report_id AND version=q.report_version AND status='issued' AND is_active;
 IF r.id IS NULL THEN RAISE EXCEPTION 'GRN needs current issued IRN';END IF;
 SELECT * INTO i FROM purchase_inspections WHERE id=r.inspection_id AND version=r.inspection_version AND status='cleared' AND is_active;
 IF i.id IS NULL OR NOT EXISTS(SELECT 1 FROM purchase_acceptances WHERE id=i.acceptance_id AND version=i.acceptance_version AND status='accepted' AND is_active) OR NOT EXISTS(SELECT 1 FROM purchase_technical_cases WHERE id=i.technical_id AND version=i.technical_version AND state IN('approved','approved_with_comments') AND is_active) THEN RAISE EXCEPTION 'GRN source evidence is no longer current';END IF;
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
