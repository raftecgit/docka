-- =====================================================================
-- 035 · Ro-Ro R6 — Gate da cegonha (extensão do SAV)
--   • o agendamento do SAV (Veículos – descarga/carga) leva a lista de VINs em carrier_load_items
--   • conferência no gate por VIN (OK / avaria / recusado) e handover assinado pelo motorista
--   • a saída no gate só passa com o handover feito; os VINs carregados viram "entregues" na saída
-- =====================================================================
BEGIN;

ALTER TABLE carrier_load_items
    ADD COLUMN gate_check text CHECK (gate_check IN ('ok','damage')),
    ADD COLUMN gate_note  text,
    ADD COLUMN created_at timestamptz NOT NULL DEFAULT now();
-- um VIN uma vez por agendamento
CREATE UNIQUE INDEX ux_carrier_load_items_appt_vehicle ON carrier_load_items (appointment_id, cargo_vehicle_id) WHERE appointment_id IS NOT NULL;
CREATE INDEX ix_carrier_load_items_vehicle ON carrier_load_items (cargo_vehicle_id);

CREATE TABLE roro_handovers (
    appointment_id uuid PRIMARY KEY REFERENCES appointments(id) ON DELETE CASCADE,
    tenant_id      uuid NOT NULL REFERENCES tenants(id),
    facility_id    uuid NOT NULL REFERENCES facilities(id),
    signer_name    text NOT NULL,
    signer_doc     text,
    signature_key  text NOT NULL,
    key_receipt_id uuid REFERENCES roro_key_receipts(id),
    done_by        uuid REFERENCES users(id),
    done_at        timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE roro_handovers ENABLE ROW LEVEL SECURITY;
ALTER TABLE roro_handovers FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON roro_handovers
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON roro_handovers TO app_runtime;
GRANT SELECT ON roro_handovers TO app_readonly;
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON roro_handovers FOR EACH ROW EXECUTE FUNCTION trg_audit_row();

ALTER TABLE vehicle_events DROP CONSTRAINT vehicle_events_event_type_check;
ALTER TABLE vehicle_events ADD CONSTRAINT vehicle_events_event_type_check
    CHECK (event_type IN ('advised','updated','cancelled','received','discharged','parked','moved','inspected','held','released',
                          'delivered','loaded','trouble','key','short_shipped','late_receipt','repair','on_carrier'));

INSERT INTO permissions (code, module, description, description_i18n) VALUES
 ('roro.gate', 'roro', 'Ro-Ro: conferência da cegonha no gate (VINs, vistoria, assinatura, Transit Pass e handover)',
  '{"pt-BR":"Ro-Ro: conferência da cegonha no gate (VINs, vistoria, assinatura, Transit Pass e handover)","es":"Ro-Ro: conferencia del portavehículos en el gate (VIN, inspección, firma, Transit Pass y handover)","en":"Ro-Ro: car carrier check at the gate (VINs, inspection, signature, transit pass and handover)"}');
INSERT INTO role_permissions (role_id, permission_code)
SELECT r.id, p.code FROM roles r JOIN (VALUES
    ('admin', 'roro.gate'), ('supervisor', 'roro.gate'), ('roro_supervisor', 'roro.gate'), ('roro_clerk', 'roro.gate'),
    -- o supervisor Ro-Ro agenda e passa a cegonha no gate do terminal de veículos
    ('roro_supervisor', 'appointments.view'), ('roro_supervisor', 'appointments.create'), ('roro_supervisor', 'appointments.cancel'),
    ('roro_supervisor', 'gate.operate'), ('roro_clerk', 'appointments.view'), ('roro_clerk', 'gate.operate')
  ) p(role, code) ON r.code = p.role AND r.tenant_id IS NULL
ON CONFLICT DO NOTHING;

COMMIT;
