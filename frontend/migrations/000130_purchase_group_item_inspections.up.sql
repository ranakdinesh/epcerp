CREATE OR REPLACE FUNCTION public.protect_purchase_inspection() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE o purchase_orders;a purchase_acceptances;t purchase_technical_cases;expected jsonb;q jsonb;i jsonb;ordered_item jsonb;point jsonb;codes text[]='{}';day date;BEGIN
 SELECT * INTO o FROM purchase_orders WHERE id=NEW.order_id AND project_id=NEW.project_id AND version=NEW.order_version AND state='released' AND is_active;
 IF o.id IS NOT NULL THEN
  IF o.source_snapshot ? 'group_scope' THEN
   SELECT item INTO ordered_item FROM jsonb_array_elements(o.source_snapshot->'group_scope'->'items') item
     WHERE item->>'package_id'=NEW.package_id::text;
   IF ordered_item IS NULL THEN RAISE EXCEPTION 'Inspection item must belong to the released lump-sum PO';END IF;
  ELSIF o.package_id<>NEW.package_id THEN
   RAISE EXCEPTION 'Inspection package must match its released PO';
  END IF;
 END IF;
 SELECT * INTO a FROM purchase_acceptances WHERE id=NEW.acceptance_id AND project_id=NEW.project_id AND package_id=o.package_id AND order_id=NEW.order_id AND order_version=NEW.order_version AND version=NEW.acceptance_version AND status='accepted' AND is_active;
 SELECT * INTO t FROM purchase_technical_cases WHERE id=NEW.technical_id AND project_id=NEW.project_id AND package_id=NEW.package_id AND version=NEW.technical_version AND state IN('approved','approved_with_comments') AND is_active;
 IF o.id IS NULL OR a.id IS NULL OR t.id IS NULL THEN RAISE EXCEPTION 'Inspection requires its current released PO, unconditional acceptance and approved technical kit';END IF;
 SELECT d INTO q FROM jsonb_array_elements(t.data->'documents') d WHERE d->>'kind'='qap' AND d->>'status'='received' AND d->>'is_active'='true';
 IF q IS NULL OR t.data->'approval'->>'qap_approved' IS DISTINCT FROM 'true' OR (t.state='approved_with_comments' AND t.data->'approval'->>'conditions_closed' IS DISTINCT FROM 'true') OR NOT EXISTS(SELECT 1 FROM purchase_technical_files WHERE id=(q->>'file_id')::uuid AND case_id=t.id AND purpose='document' AND is_active) OR NOT EXISTS(SELECT 1 FROM purchase_technical_files WHERE id=(t.data->'approval'->>'file_id')::uuid AND case_id=t.id AND purpose='client_approval' AND is_active) THEN RAISE EXCEPTION 'Inspection requires actual approved QAP and signed client approval files';END IF;
 expected=jsonb_build_object('project_id',NEW.project_id,'package_id',NEW.package_id,'order_id',o.id,'order_version',o.version,'number',o.number,'date',o.data->'details'->>'date','supplier_id',o.source_snapshot->'supplier'->>'id','supplier_name',o.source_snapshot->'supplier'->>'name','description',coalesce(ordered_item->>'description',o.source_snapshot->>'description'),'quantity',coalesce(ordered_item->>'quantity',o.source_snapshot->>'quantity'),'uom',coalesce(ordered_item->>'uom',o.source_snapshot->>'uom'),'acceptance_id',a.id,'acceptance_version',a.version,'technical_id',t.id,'technical_version',t.version,'technical_revision',t.revision,'qap_reference',t.data->'approval'->>'reference','qap_date',t.data->'approval'->>'date','qap_file_id',q->>'file_id','signed_approval_file_id',t.data->'approval'->>'file_id','available',true,'blockers','[]'::jsonb);
 IF NEW.source_snapshot IS DISTINCT FROM expected THEN RAISE EXCEPTION 'Inspection source must equal its current approved evidence';END IF;
 IF NEW.data->>'id' IS DISTINCT FROM NEW.id::text OR NEW.data->>'project_id' IS DISTINCT FROM NEW.project_id::text OR NEW.data->>'package_id' IS DISTINCT FROM NEW.package_id::text OR NEW.data->>'version' IS DISTINCT FROM NEW.version::text OR NEW.data->>'revision' IS DISTINCT FROM NEW.revision::text OR NEW.data->>'is_active' IS DISTINCT FROM NEW.is_active::text OR NEW.data->'source_snapshot' IS DISTINCT FROM NEW.source_snapshot OR NEW.data->'inspection'->>'status' IS DISTINCT FROM NEW.status THEN RAISE EXCEPTION 'Inspection projection mismatch';END IF;
 i=NEW.data->'inspection';
 IF jsonb_typeof(i->'witness_points') IS DISTINCT FROM 'array' OR jsonb_array_length(i->'witness_points')>100 THEN RAISE EXCEPTION 'Inspection has a bounded witness checklist';END IF;
 IF coalesce(i->>'inspection_agency','') NOT IN('','client_consultant','tpi','internal_qc') THEN RAISE EXCEPTION 'Choose a declared inspection agency';END IF;
 IF NEW.status='call_received' AND (length(trim(coalesce(i->>'call_notice_ref','')))=0 OR coalesce(i->>'call_date','')='') THEN RAISE EXCEPTION 'Vendor inspection call needs reference and actual date';END IF;
 IF NEW.status IN('scheduled','cleared','rejected') AND length(trim(coalesce(i->>'factory_location','')))=0 THEN RAISE EXCEPTION 'Inspection requires the actual factory';END IF;
 IF NEW.status='scheduled' AND coalesce(i->>'scheduled_date','')='' AND coalesce(i->>'actual_date','')='' THEN RAISE EXCEPTION 'Schedule an inspection date';END IF;
 IF NEW.status IN('cleared','rejected') AND (coalesce(i->>'actual_date','')='' OR length(trim(coalesce(i->>'inspector_name','')))=0 OR length(trim(coalesce(i->>'findings','')))=0 OR coalesce(i->>'inspection_agency','')='') THEN RAISE EXCEPTION 'Final inspection requires actual visit, inspector, agency and findings';END IF;
 FOR point IN SELECT value FROM jsonb_array_elements(i->'witness_points') LOOP
  IF jsonb_typeof(point) IS DISTINCT FROM 'object' OR length(trim(coalesce(point->>'code','')))=0 OR length(point->>'code')>60 OR length(trim(coalesce(point->>'title','')))=0 OR length(point->>'title')>1000 OR length(coalesce(point->>'remarks',''))>2000 OR jsonb_typeof(point->'is_witness') IS DISTINCT FROM 'boolean' OR jsonb_typeof(point->'is_cleared') IS DISTINCT FROM 'boolean' THEN RAISE EXCEPTION 'Witness points require explicit valid code, title and flags';END IF;
  IF lower(point->>'code')=ANY(codes) THEN RAISE EXCEPTION 'Witness point codes must be unique';END IF;
  codes=array_append(codes,lower(point->>'code'));
  IF NEW.status='cleared' AND point->>'is_witness'='true' AND point->>'is_cleared'<>'true' THEN RAISE EXCEPTION 'Clear every mandatory QAP witness point';END IF;
 END LOOP;
 IF NEW.status='cleared' AND jsonb_array_length(i->'witness_points')=0 AND length(trim(coalesce(i->>'no_witness_points_reason','')))=0 THEN RAISE EXCEPTION 'An empty approved QAP checklist requires a clearance reason';END IF;
 IF jsonb_array_length(i->'witness_points')>0 AND coalesce(i->>'no_witness_points_reason','')<>'' THEN RAISE EXCEPTION 'No-points reason applies only to empty checklists';END IF;
 FOR q IN SELECT to_jsonb(x) FROM unnest(ARRAY['call_date','scheduled_date','actual_date']) x LOOP
  IF coalesce(i->>(q#>>'{}'),'')<>'' THEN
   day=(i->>(q#>>'{}'))::date;
   IF day<(o.data->'details'->>'date')::date OR (q#>>'{}')<>'scheduled_date' AND day>(NEW.updated_at AT TIME ZONE 'Asia/Kolkata')::date OR (q#>>'{}')<>'call_date' AND coalesce(i->>'call_date','')<>'' AND day<(i->>'call_date')::date OR (q#>>'{}')='actual_date' AND day<(t.data->'approval'->>'date')::date THEN RAISE EXCEPTION 'Inspection dates must reflect actual approved evidence';END IF;
  END IF;
 END LOOP;
 IF TG_OP='INSERT' AND (NEW.version<>1 OR NEW.revision<>1) THEN RAISE EXCEPTION 'Inspection begins at version and revision one';END IF;
 IF TG_OP='UPDATE' THEN
  IF NEW.id<>OLD.id OR NEW.project_id<>OLD.project_id OR NEW.package_id<>OLD.package_id OR NEW.created_at<>OLD.created_at OR NEW.created_by_id IS DISTINCT FROM OLD.created_by_id OR NEW.version<>OLD.version+1 THEN RAISE EXCEPTION 'Inspection ownership and audit must be retained';END IF;
  IF NEW.revision=OLD.revision THEN
   IF OLD.status IN('cleared','rejected') OR NEW.source_snapshot IS DISTINCT FROM OLD.source_snapshot THEN RAISE EXCEPTION 'Final or stale inspection requires an explicit revision';END IF;
  ELSIF NEW.revision<>OLD.revision+1 OR NEW.status<>'not_scheduled' OR i IS DISTINCT FROM jsonb_build_object('status','not_scheduled','call_notice_ref','','call_date','','scheduled_date','','actual_date','','inspection_agency','','inspector_name','','factory_location','','witness_points','[]'::jsonb,'no_witness_points_reason','','findings','') THEN RAISE EXCEPTION 'Revision must reset current results and retain old evidence';END IF;
 END IF;
 RETURN NEW;END $$;

CREATE OR REPLACE FUNCTION public.protect_purchase_inspection_report() RETURNS trigger
    LANGUAGE plpgsql
    AS $_$ DECLARE i purchase_inspections;a purchase_acceptances;t purchase_technical_cases;r jsonb;expected jsonb;qty numeric;BEGIN
 SELECT * INTO i FROM purchase_inspections WHERE id=NEW.inspection_id AND project_id=NEW.project_id AND package_id=NEW.package_id AND version=NEW.inspection_version AND status='cleared' AND is_active;
 IF i.id IS NULL THEN RAISE EXCEPTION 'IR / IRN requires its current cleared inspection';END IF;
 SELECT * INTO a FROM purchase_acceptances WHERE id=i.acceptance_id AND version=i.acceptance_version AND status='accepted' AND is_active;
 SELECT * INTO t FROM purchase_technical_cases WHERE id=i.technical_id AND version=i.technical_version AND state IN('approved','approved_with_comments') AND is_active;
 IF a.id IS NULL OR t.id IS NULL THEN RAISE EXCEPTION 'Inspection report source evidence is no longer current';END IF;
 expected=jsonb_build_object('project_id',NEW.project_id,'package_id',NEW.package_id,'inspection_id',i.id,'inspection_version',i.version,'inspection_revision',i.revision,'actual_date',i.data->'inspection'->>'actual_date','order_id',i.source_snapshot->>'order_id','order_version',i.source_snapshot->'order_version','number',i.source_snapshot->>'number','supplier_name',i.source_snapshot->>'supplier_name','description',i.source_snapshot->>'description','quantity',i.source_snapshot->>'quantity','uom',i.source_snapshot->>'uom','qap_reference',i.source_snapshot->>'qap_reference','available',true,'blockers','[]'::jsonb);
 IF NEW.source_snapshot IS DISTINCT FROM expected THEN RAISE EXCEPTION 'Report source must equal its current inspected material';END IF;
 IF NEW.data->>'id' IS DISTINCT FROM NEW.id::text OR NEW.data->>'project_id' IS DISTINCT FROM NEW.project_id::text OR NEW.data->>'package_id' IS DISTINCT FROM NEW.package_id::text OR NEW.data->>'version' IS DISTINCT FROM NEW.version::text OR NEW.data->>'revision' IS DISTINCT FROM NEW.revision::text OR NEW.data->>'is_active' IS DISTINCT FROM NEW.is_active::text OR NEW.data->'source_snapshot' IS DISTINCT FROM NEW.source_snapshot OR NEW.data->'report'->>'status' IS DISTINCT FROM NEW.status THEN RAISE EXCEPTION 'Inspection report projection mismatch';END IF;
 r=NEW.data->'report';
 IF r->>'uom' IS DISTINCT FROM i.source_snapshot->>'uom' THEN RAISE EXCEPTION 'Report unit is inherited from inspected material';END IF;
 IF coalesce(r->>'cleared_quantity','') !~ '^(0|[1-9][0-9]{0,11})(\.[0-9]{1,6})?$' THEN RAISE EXCEPTION 'Use an exact report quantity';END IF;
 qty=(r->>'cleared_quantity')::numeric;
 IF qty>(i.source_snapshot->>'quantity')::numeric OR NEW.status='issued' AND qty<=0 THEN RAISE EXCEPTION 'Report quantity must match its actual inspected material allowance';END IF;
 IF NEW.status='issued' AND (length(trim(coalesce(r->>'ir_number','')))=0 OR length(trim(coalesce(r->>'irn_number','')))=0 OR coalesce(r->>'issue_date','')='') THEN RAISE EXCEPTION 'Issued report needs IR, IRN and actual issue date';END IF;
 IF length(coalesce(r->>'ir_number',''))>200 OR length(coalesce(r->>'irn_number',''))>200 OR length(coalesce(r->>'issuing_authority',''))>300 OR length(coalesce(r->>'file_name',''))>500 THEN RAISE EXCEPTION 'Report fields exceed their limits';END IF;
 IF coalesce(r->>'issue_date','')<>'' AND ((r->>'issue_date')::date<(i.data->'inspection'->>'actual_date')::date OR (r->>'issue_date')::date>(NEW.updated_at AT TIME ZONE 'Asia/Kolkata')::date) THEN RAISE EXCEPTION 'Report issue date must follow the actual inspection and cannot be future';END IF;
 IF TG_OP='INSERT' AND (NEW.version<>1 OR NEW.revision<>1) THEN RAISE EXCEPTION 'Report begins at version and revision one';END IF;
 IF TG_OP='UPDATE' THEN
  IF NEW.id<>OLD.id OR NEW.project_id<>OLD.project_id OR NEW.package_id<>OLD.package_id OR NEW.created_at<>OLD.created_at OR NEW.created_by_id IS DISTINCT FROM OLD.created_by_id OR NEW.version<>OLD.version+1 THEN RAISE EXCEPTION 'Report ownership and audit must be retained';END IF;
  IF NEW.revision=OLD.revision THEN
   IF OLD.status='issued' OR NEW.source_snapshot IS DISTINCT FROM OLD.source_snapshot THEN RAISE EXCEPTION 'Issued or obsolete report requires a revision';END IF;
  ELSIF NEW.revision<>OLD.revision+1 OR NEW.status<>'pending' OR (r - ARRAY['expected_ir_date','expected_irn_date']) IS DISTINCT FROM jsonb_build_object('status','pending','ir_number','','irn_number','','issue_date','','issuing_authority','','cleared_quantity','0','uom',i.source_snapshot->>'uom','file_name','') THEN RAISE EXCEPTION 'Report revision resets issuance and retains old evidence';END IF;
 END IF;
 RETURN NEW;END $_$;
