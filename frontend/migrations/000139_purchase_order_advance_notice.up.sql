ALTER TABLE public.communication_notices
    DROP CONSTRAINT communication_action,
    ADD CONSTRAINT communication_action CHECK (
        decision_action IN ('approved', 'rejected', 'returned', 'cancelled', 'submit', 'accounts_decision', 'assigned')
        OR (notice_kind='purchase_advance' AND decision_action IN ('disburse','release'))
    );

CREATE OR REPLACE FUNCTION public.protect_communication_notice() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
 IF TG_OP='INSERT' THEN
  IF NEW.version<>1 OR NEW.read_at IS NOT NULL OR NEW.acknowledged_at IS NOT NULL OR NEW.created_at<>NEW.updated_at OR NEW.created_by_id IS DISTINCT FROM NEW.updated_by_id THEN
    RAISE EXCEPTION 'New notice must be unread with source attribution';
  END IF;
  IF NEW.notice_kind='director' THEN
    IF NEW.project_id IS NULL THEN RAISE EXCEPTION 'Director notice requires project'; END IF;
    IF NOT EXISTS(SELECT 1 FROM business_events e WHERE e.id=NEW.source_event_id AND e.source_module IN('finance_approvals','finance_accounts_acceptance') AND e.entity_type='financial_decision' AND e.entity_id=NEW.decision_id AND e.entity_version=NEW.source_version AND e.action=NEW.decision_action AND e.actor_id=NEW.created_by_id AND e.actor_kind='user' AND e.scope_kind='project' AND e.scope_id=NEW.project_id AND e.visibility='restricted' AND e.occurred_at=NEW.created_at) THEN
      RAISE EXCEPTION 'Notice source must be its recorded financial decision';
    END IF;
    IF NOT EXISTS(SELECT 1 FROM organisation_director_designation d JOIN auth.users u ON u.id=d.user_id WHERE d.id=NEW.director_designation_id AND d.version=NEW.director_version AND d.user_id=NEW.recipient_id AND d.is_active AND u.is_active) THEN
      RAISE EXCEPTION 'Notice requires the effective Director';
    END IF;
  ELSIF NEW.notice_kind='tender_manager' THEN
    IF NEW.project_id IS NOT NULL OR NEW.director_designation_id IS NOT NULL OR NEW.director_version<>0 OR NEW.source_action_id IS NULL OR NEW.title='' OR NOT EXISTS(
      SELECT 1 FROM business_events e WHERE e.id=NEW.source_event_id AND e.source_module='tender_fms' AND e.entity_type='tender_assignment'
      AND e.entity_id=NEW.decision_id AND e.entity_version=NEW.source_version AND e.action='manager_assigned' AND NEW.decision_action='assigned'
      AND e.actor_id=NEW.created_by_id AND e.actor_kind='user' AND e.scope_kind='platform' AND e.scope_id IS NULL AND e.visibility='restricted' AND e.occurred_at=NEW.created_at
    ) THEN
      RAISE EXCEPTION 'Tender Manager notice requires its recorded assignment source';
    END IF;
  ELSIF NEW.notice_kind='supplier_review' THEN
    IF NEW.project_id IS NOT NULL OR NEW.director_designation_id IS NOT NULL OR NEW.director_version<>0 OR NEW.title='' OR NOT EXISTS(
      SELECT 1 FROM business_events e JOIN supplier_review_assignments a ON a.id=e.entity_id
      WHERE e.id=NEW.source_event_id AND e.source_module='supplier_review_assignments' AND e.entity_type='supplier_review_assignment'
      AND e.entity_id=NEW.decision_id AND e.entity_version=NEW.source_version AND e.action='assigned' AND NEW.decision_action='assigned'
      AND e.actor_id=NEW.created_by_id AND e.actor_kind='user' AND e.scope_kind='platform' AND e.scope_id IS NULL
      AND e.visibility='restricted' AND e.occurred_at=NEW.created_at AND a.version=NEW.source_version AND a.user_id=NEW.recipient_id AND a.is_active
      AND NEW.link='/dashboard?screen=suppliers&supplier_id='||a.supplier_id::text
    ) THEN
      RAISE EXCEPTION 'Supplier review notice requires current recorded assignment';
    END IF;
  ELSIF NEW.notice_kind='procurement_manager' THEN
    IF NEW.project_id IS NULL OR NEW.director_designation_id IS NOT NULL OR NEW.director_version<>0 OR NEW.title='' OR NEW.link !~ '^/dashboard\?screen=purchase-fms' OR NOT EXISTS(
      SELECT 1 FROM business_events e
      WHERE e.id=NEW.source_event_id AND e.source_module IN ('projects', 'purchase_fms')
      AND e.entity_id=NEW.decision_id AND e.entity_version=NEW.source_version
      AND e.actor_id=NEW.created_by_id AND e.actor_kind='user' AND e.scope_kind='project' AND e.scope_id=NEW.project_id
      AND e.visibility='restricted' AND e.occurred_at=NEW.created_at
    ) THEN
      RAISE EXCEPTION 'Procurement manager notice requires recorded project purchase source';
    END IF;
  ELSIF NEW.notice_kind='purchase_advance' AND NEW.decision_action='release' THEN
    IF NEW.project_id IS NULL OR NEW.director_designation_id IS NOT NULL OR NEW.director_version<>0
      OR NEW.title='' OR NOT EXISTS (
        SELECT 1 FROM business_events e JOIN purchase_orders o ON o.id=e.entity_id
        WHERE e.id=NEW.source_event_id AND e.source_module='purchase_orders'
          AND e.entity_type='purchase_order' AND e.action='release'
          AND e.entity_id=NEW.decision_id AND e.entity_version=NEW.source_version
          AND e.actor_id=NEW.created_by_id AND e.actor_kind='user'
          AND e.scope_kind='project' AND e.scope_id=NEW.project_id
          AND e.visibility='restricted' AND e.occurred_at=NEW.created_at
          AND o.project_id=NEW.project_id AND o.version=NEW.source_version
          AND o.is_active AND o.state='released'
          AND o.data->'details'->'notify_accounts_on_release'='true'::jsonb
          AND NEW.link='/dashboard?screen=purchase-advances&project='||o.project_id::text||'&package='||o.package_id::text
      ) THEN
      RAISE EXCEPTION 'Advance notice requires an issued PO marked for an Accounts notice';
    END IF;
  ELSIF NEW.notice_kind='purchase_advance' THEN
    IF NEW.project_id IS NULL OR NEW.director_designation_id IS NOT NULL OR NEW.director_version<>0
      OR NEW.title='' OR NOT EXISTS (
        SELECT 1 FROM business_events e JOIN purchase_advances a ON a.id=e.entity_id
        WHERE e.id=NEW.source_event_id AND e.source_module='purchase_advances'
          AND e.entity_type='purchase_advance' AND e.action=NEW.decision_action
          AND e.entity_id=NEW.decision_id AND e.entity_version=NEW.source_version
          AND e.actor_id=NEW.created_by_id AND e.actor_kind='user'
          AND e.scope_kind='project' AND e.scope_id=NEW.project_id
          AND e.visibility='restricted' AND e.occurred_at=NEW.created_at
          AND a.project_id=NEW.project_id AND a.version=NEW.source_version
          AND (
            (e.action='submit' AND a.state='requested' AND NEW.link LIKE '/dashboard?screen=purchase-advances%')
            OR (e.action='disburse' AND a.state='disbursed' AND a.data->'details'->>'kind'='payment'
              AND a.data->>'submitted_by_id'=NEW.recipient_id::text
              AND NEW.link='/dashboard?screen=purchase-fms&project='||a.project_id::text||'&step=PUR-11&package='||a.package_id::text)
          )
      ) THEN
      RAISE EXCEPTION 'Advance notice requires its saved submission or disbursement';
    END IF;
  ELSE
    IF NEW.project_id IS NULL THEN RAISE EXCEPTION 'Quotation notice requires project'; END IF;
    IF NEW.director_designation_id IS NOT NULL OR NEW.director_version<>0 OR NEW.title='' OR NEW.link !~ '^/dashboard\?' OR NOT EXISTS(
      SELECT 1 FROM business_events e WHERE e.id=NEW.source_event_id AND e.source_module='quotation_approvals' AND e.entity_type='quotation_approval_set'
      AND e.entity_id=NEW.decision_id AND e.entity_version=NEW.source_version AND e.action=NEW.decision_action AND e.action IN('submit','accounts_decision')
      AND e.actor_id=NEW.created_by_id AND e.scope_kind='project' AND e.scope_id=NEW.project_id AND e.visibility='restricted' AND e.occurred_at=NEW.created_at
    ) THEN
      RAISE EXCEPTION 'Addressed quotation notice requires its recorded source';
    END IF;
  END IF;
 ELSE
  IF ROW(NEW.source_action_id,NEW.notice_kind,NEW.title,NEW.link,NEW.id,NEW.source_event_id,NEW.recipient_id,NEW.director_designation_id,NEW.director_version,NEW.decision_id,NEW.project_id,NEW.source_version,NEW.decision_action,NEW.is_active,NEW.created_at,NEW.created_by_id) IS DISTINCT FROM ROW(OLD.source_action_id,OLD.notice_kind,OLD.title,OLD.link,OLD.id,OLD.source_event_id,OLD.recipient_id,OLD.director_designation_id,OLD.director_version,OLD.decision_id,OLD.project_id,OLD.source_version,OLD.decision_action,OLD.is_active,OLD.created_at,OLD.created_by_id) THEN
    RAISE EXCEPTION 'Notice identity and addressed source are immutable';
  END IF;
  IF NEW.version<>OLD.version+1 OR NEW.updated_by_id IS DISTINCT FROM NEW.recipient_id OR NEW.updated_at<OLD.updated_at OR (OLD.read_at IS NOT NULL AND NEW.read_at IS DISTINCT FROM OLD.read_at) OR (OLD.acknowledged_at IS NOT NULL AND NEW.acknowledged_at IS DISTINCT FROM OLD.acknowledged_at) OR ROW(NEW.read_at,NEW.acknowledged_at) IS NOT DISTINCT FROM ROW(OLD.read_at,OLD.acknowledged_at) THEN
    RAISE EXCEPTION 'Notice receipts must advance monotonically for the recipient';
  END IF;
 END IF;
 RETURN NEW;
END $$;
