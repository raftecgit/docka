-- =====================================================================
-- 037 · Ro-Ro R8 — Rastreamento por VIN e apuração de quantidades para o faturamento
--   O Docka apura só QUANTIDADES (handling de descarga e embarque, vehicle-days excedentes aos free days,
--   serviços executados e PDI); a tarifa e a nota ficam com o sistema de billing.
--   • roro_charge_closures / roro_charge_items: fechamento da apuração por lote (BL/booking, navio, sacado),
--     com cada quantidade ligada ao chassi e à origem — o mesmo evento não entra em dois fechamentos
--   • integration_tokens: chaves de acesso de sistemas externos (o billing lê os fechamentos pela API);
--     criadas no servidor por deploy/token-billing.mjs, guardadas só como hash
-- =====================================================================
BEGIN;

CREATE SEQUENCE roro_charge_seq;
GRANT USAGE, SELECT ON SEQUENCE roro_charge_seq TO app_runtime;

CREATE TABLE roro_charge_closures (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id        uuid NOT NULL REFERENCES tenants(id),
    facility_id      uuid NOT NULL REFERENCES facilities(id),
    number           text NOT NULL,
    flow             text NOT NULL CHECK (flow IN ('import','export','transshipment')),
    bl_booking       text,
    vessel_visit_id  uuid REFERENCES vessel_visits(id),
    payer_company_id uuid REFERENCES companies(id),
    payer_name       text,
    payer_cnpj       text,
    as_of            date NOT NULL,
    status           text NOT NULL DEFAULT 'closed' CHECK (status IN ('closed','billed','cancelled')),
    units            integer NOT NULL DEFAULT 0,
    summary          jsonb NOT NULL DEFAULT '{}',
    billing_ref      text,
    billed_at        timestamptz,
    billed_via       text CHECK (billed_via IN ('api','manual')),
    file_written_at  timestamptz,
    cancel_reason    text,
    cancelled_at     timestamptz,
    created_by       uuid REFERENCES users(id),
    created_at       timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, number),
    CHECK (status <> 'cancelled' OR cancel_reason IS NOT NULL),
    CHECK (status <> 'billed' OR billed_at IS NOT NULL)
);
CREATE INDEX ix_roro_charge_closures_list ON roro_charge_closures (facility_id, created_at DESC);
CREATE INDEX ix_roro_charge_closures_ready ON roro_charge_closures (tenant_id, created_at) WHERE status = 'closed';

CREATE TABLE roro_charge_items (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id    uuid NOT NULL REFERENCES tenants(id),
    closure_id   uuid NOT NULL REFERENCES roro_charge_closures(id) ON DELETE CASCADE,
    vehicle_id   uuid NOT NULL REFERENCES cargo_vehicles(id),
    kind         text NOT NULL CHECK (kind IN ('handling_discharge','handling_load','storage','service','pdi')),
    code         text,
    source_id    uuid,
    qty          numeric(10,2) NOT NULL CHECK (qty > 0),
    period_from  date,
    period_to    date,
    data         jsonb NOT NULL DEFAULT '{}',
    active       boolean NOT NULL DEFAULT true
);
CREATE INDEX ix_roro_charge_items_closure ON roro_charge_items (closure_id);
CREATE INDEX ix_roro_charge_items_vehicle ON roro_charge_items (vehicle_id) WHERE active;
-- o mesmo handling e o mesmo serviço/vistoria só entram uma vez (fechamento cancelado libera)
CREATE UNIQUE INDEX ux_roro_charge_items_handling ON roro_charge_items (vehicle_id, kind) WHERE active AND kind IN ('handling_discharge','handling_load');
CREATE UNIQUE INDEX ux_roro_charge_items_source ON roro_charge_items (source_id) WHERE active AND source_id IS NOT NULL;

CREATE TABLE integration_tokens (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id    uuid NOT NULL REFERENCES tenants(id),
    name         text NOT NULL,
    token_hash   text NOT NULL UNIQUE,
    scopes       text[] NOT NULL,
    created_at   timestamptz NOT NULL DEFAULT now(),
    last_used_at timestamptz,
    expires_at   timestamptz,
    revoked_at   timestamptz
);

DO $$
DECLARE t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['roro_charge_closures','roro_charge_items','integration_tokens'] LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
        EXECUTE format($p$CREATE POLICY tenant_isolation ON %I
            USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
            WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)$p$, t);
        -- a chave muda a cada uso (last_used_at): não vai para a auditoria; criar e revogar ficam no log do script
        IF t <> 'integration_tokens' THEN
            EXECUTE format('CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION trg_audit_row()', t);
        END IF;
    END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE, DELETE ON roro_charge_closures, roro_charge_items TO app_runtime;
GRANT SELECT ON roro_charge_closures, roro_charge_items TO app_readonly;
-- a aplicação não lê nem cria chaves; só as confere pela função abaixo
REVOKE ALL ON integration_tokens FROM app_runtime;

-- Confere uma chave (pelo hash) antes de existir sessão; marca o uso. Devolve só o cliente e os escopos.
CREATE OR REPLACE FUNCTION integration_token_resolve(p_hash text) RETURNS TABLE (token_id uuid, tenant_id uuid, name text, scopes text[])
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public AS $$
    UPDATE integration_tokens k SET last_used_at = now()
     WHERE k.token_hash = p_hash AND k.revoked_at IS NULL AND (k.expires_at IS NULL OR k.expires_at > now())
       AND EXISTS (SELECT 1 FROM tenants x WHERE x.id = k.tenant_id AND x.active)
    RETURNING k.id, k.tenant_id, k.name, k.scopes;
$$;
REVOKE ALL ON FUNCTION integration_token_resolve(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION integration_token_resolve(text) TO app_runtime;

INSERT INTO permissions (code, module, description, description_i18n) VALUES
 ('roro.billing', 'roro', 'Ro-Ro: apurar e fechar as quantidades para o faturamento',
  '{"pt-BR":"Ro-Ro: apurar e fechar as quantidades para o faturamento","es":"Ro-Ro: calcular y cerrar las cantidades para la facturación","en":"Ro-Ro: compute and close billing quantities"}');
INSERT INTO role_permissions (role_id, permission_code)
SELECT r.id, 'roro.billing' FROM roles r WHERE r.tenant_id IS NULL AND r.code IN ('admin','supervisor','roro_supervisor')
ON CONFLICT DO NOTHING;

COMMIT;
