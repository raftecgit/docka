-- =====================================================================
--  Dados de DESENVOLVIMENTO do Docka. Nunca rode em produção.
--  Rodar como postgres, depois das migrações 001 a 018:
--    sudo -u postgres psql -d docka < scripts/dev-seed.sql
--  Pode rodar de novo: não duplica nada.
--
--  Logins criados (senha de todos: Docka@2026!)
--    ana@docka.dev     Administradora · Terminal Santos (2 instalações → escolhe na entrada)
--    carlos@docka.dev  Operador de gate · só STS01 (pode ver cadastros, não alterar)
--    bruno@docka.dev   Administrador · Outro cliente
--    multi@docka.dev   existe nos dois clientes (testa a escolha de empresa)
--    bloqueio@docka.dev usado pelo teste automático de bloqueio por tentativas
-- =====================================================================

-- Usuários de banco da API (troque as senhas fora do ambiente local)
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'api_user') THEN
    CREATE ROLE api_user LOGIN PASSWORD 'dev-api-pass' IN ROLE app_runtime;    -- consultas da aplicação (sujeito ao RLS)
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'auth_user') THEN
    CREATE ROLE auth_user LOGIN PASSWORD 'dev-auth-pass' IN ROLE app_auth;     -- só login e sessões
  END IF;
END $$;

-- Clientes
INSERT INTO tenants (id, name) VALUES
 ('11111111-1111-1111-1111-111111111111', 'Terminal Santos (dev)'),
 ('22222222-2222-2222-2222-222222222222', 'Outro cliente (dev)')
ON CONFLICT (id) DO NOTHING;
SELECT seed_tenant_defaults('11111111-1111-1111-1111-111111111111');
SELECT seed_tenant_defaults('22222222-2222-2222-2222-222222222222');

-- Em desenvolvimento a verificação em duas etapas fica desligada (o padrão da política é exigir).
UPDATE security_policies SET mfa_required = false
WHERE tenant_id IN ('11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222');

-- Instalações
INSERT INTO facilities (id, tenant_id, code, name, facility_type) VALUES
 ('f1111111-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'STS01', 'Terminal de Contêineres Santos', 'container_terminal'),
 ('f1111111-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111', 'STS02', 'Armazém Alfandegado Santos',     'bonded_warehouse'),
 ('f2222222-0000-0000-0000-000000000001', '22222222-2222-2222-2222-222222222222', 'REC01', 'Terminal Recife',                'multipurpose_terminal')
ON CONFLICT (id) DO NOTHING;

-- Usuários (hash argon2id de "Docka@2026!")
INSERT INTO users (id, tenant_id, name, email, status, locale, password_hash, password_changed_at) VALUES
 ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '11111111-1111-1111-1111-111111111111', 'Ana Ribeiro',  'ana@docka.dev',    'active', 'pt-BR',
  '$argon2id$v=19$m=65536,t=3,p=4$Tb66EHlwNwTp461NIFScWw$b4/UAfCIjur7+ZgHO+Q3PjVypGEANxM3VNArKP55YIQ', now()),
 ('aaaaaaaa-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111', 'Carlos Souza', 'carlos@docka.dev', 'active', 'pt-BR',
  '$argon2id$v=19$m=65536,t=3,p=4$Tb66EHlwNwTp461NIFScWw$b4/UAfCIjur7+ZgHO+Q3PjVypGEANxM3VNArKP55YIQ', now()),
 ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', '22222222-2222-2222-2222-222222222222', 'Bruno Lima',   'bruno@docka.dev',  'active', 'es',
  '$argon2id$v=19$m=65536,t=3,p=4$Tb66EHlwNwTp461NIFScWw$b4/UAfCIjur7+ZgHO+Q3PjVypGEANxM3VNArKP55YIQ', now()),
 ('cccccccc-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'Marta Duas Empresas', 'multi@docka.dev', 'active', 'pt-BR',
  '$argon2id$v=19$m=65536,t=3,p=4$Tb66EHlwNwTp461NIFScWw$b4/UAfCIjur7+ZgHO+Q3PjVypGEANxM3VNArKP55YIQ', now()),
 ('cccccccc-0000-0000-0000-000000000002', '22222222-2222-2222-2222-222222222222', 'Marta Duas Empresas', 'multi@docka.dev', 'active', 'pt-BR',
  '$argon2id$v=19$m=65536,t=3,p=4$Tb66EHlwNwTp461NIFScWw$b4/UAfCIjur7+ZgHO+Q3PjVypGEANxM3VNArKP55YIQ', now()),
 ('dddddddd-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'Teste Bloqueio', 'bloqueio@docka.dev', 'active', 'pt-BR',
  '$argon2id$v=19$m=65536,t=3,p=4$Tb66EHlwNwTp461NIFScWw$b4/UAfCIjur7+ZgHO+Q3PjVypGEANxM3VNArKP55YIQ', now())
ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email, password_hash = EXCLUDED.password_hash,
                               status = 'active', failed_attempts = 0, locked_until = NULL;

-- Perfis
INSERT INTO user_roles (user_id, role_id, facility_id)
SELECT v.user_id::uuid, r.id, v.facility_id::uuid
FROM (VALUES
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'admin',         NULL),
  ('aaaaaaaa-0000-0000-0000-000000000002', 'gate_operator', 'f1111111-0000-0000-0000-000000000001'),
  ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'admin',         NULL),
  ('cccccccc-0000-0000-0000-000000000001', 'admin',         NULL),
  ('cccccccc-0000-0000-0000-000000000002', 'admin',         NULL),
  ('dddddddd-0000-0000-0000-000000000001', 'gate_operator', 'f1111111-0000-0000-0000-000000000001')
) AS v(user_id, role_code, facility_id)
JOIN roles r ON r.tenant_id IS NULL AND r.code = v.role_code
ON CONFLICT DO NOTHING;

-- Empresas de exemplo
INSERT INTO companies (tenant_id, company_type, legal_name, trade_name, cnpj, city, uf, status, rntrc, scac_code) VALUES
 ('11111111-1111-1111-1111-111111111111', 'trucking',      'Alfa Transportes Rodoviários Ltda.',   'Transportadora Alfa', '11222333000181', 'Santos',    'SP', 'active',    '045123987', NULL),
 ('11111111-1111-1111-1111-111111111111', 'shipping_line', 'Linha Azul Navegação do Brasil Ltda.', 'Linha Azul',          '34028316000103', 'São Paulo', 'SP', 'active',    NULL, 'LAZU'),
 ('11111111-1111-1111-1111-111111111111', 'rail_operator', 'FerroSul Logística Ferroviária S.A.',  'FerroSul',            '02558157000162', 'Campinas',  'SP', 'active',    NULL, NULL),
 ('11111111-1111-1111-1111-111111111111', 'trucking',      'Via Porto Cargas e Transportes Ltda.', 'Via Porto Cargas',    '61198164000160', 'Santos',    'SP', 'suspended', '033987120', NULL),
 ('22222222-2222-2222-2222-222222222222', 'trucking',      'Empresa do Outro Cliente Ltda.',       'Outro',               '45997418000153', 'Recife',    'PE', 'active',    NULL, NULL)
ON CONFLICT DO NOTHING;

-- Motoristas (CPF e CNH de teste, com dígitos válidos). CNH de Pedro vence em 12 dias.
INSERT INTO drivers (id, tenant_id, full_name, nationality, cpf, id_document_type, id_document_number, id_document_country,
                     phone, cnh_number, cnh_category, cnh_expires_on, license_country, identity_status, status, approved_at, locale)
VALUES
 ('d0000000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'João Batista Ferreira', 'BR', '89388745329', 'CPF', '89388745329', 'BR',
  '(13) 99701-2201', '45732717667', 'E',  current_date + 720, 'BR', 'verified', 'active', now(), 'pt-BR'),
 ('d0000000-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111', 'Marcos Antônio Lima', 'BR', '57466099513', 'CPF', '57466099513', 'BR',
  '(13) 99702-3302', '53942703570', 'E',  current_date + 400, 'BR', 'pending',  'active', NULL, 'pt-BR'),
 ('d0000000-0000-0000-0000-000000000003', '11111111-1111-1111-1111-111111111111', 'Pedro Henrique Costa', 'BR', '85085686659', 'CPF', '85085686659', 'BR',
  '(11) 98803-4403', '65242145807', 'AE', current_date + 12,  'BR', 'verified', 'active', now(), 'pt-BR'),
 ('d0000000-0000-0000-0000-000000000004', '11111111-1111-1111-1111-111111111111', 'Ricardo Gómez', 'AR', NULL, 'DNI', '30123456', 'AR',
  '+54 9 11 5555-0101', 'B-30123456', 'E', current_date + 900, 'AR', 'pending', 'active', NULL, 'es'),
 ('d0000000-0000-0000-0000-000000000005', '11111111-1111-1111-1111-111111111111', 'Sérgio Ramos', 'BR', '88623112300', 'CPF', '88623112300', 'BR',
  '(13) 99705-6605', '13424958720', 'B',  current_date + 500, 'BR', 'rejected', 'suspended', NULL, 'pt-BR'),
 ('d0000000-0000-0000-0000-000000000006', '22222222-2222-2222-2222-222222222222', 'Motorista do Outro Cliente', 'BR', '26629498305', 'CPF', '26629498305', 'BR',
  '(81) 99706-7706', '83229037910', 'E',  current_date + 600, 'BR', 'verified', 'active', now(), 'pt-BR')
ON CONFLICT (id) DO NOTHING;

INSERT INTO driver_companies (driver_id, company_id)
SELECT d.id::uuid, c.id FROM (VALUES
  ('d0000000-0000-0000-0000-000000000001', '11222333000181'),
  ('d0000000-0000-0000-0000-000000000002', '11222333000181'),
  ('d0000000-0000-0000-0000-000000000003', '61198164000160'),
  ('d0000000-0000-0000-0000-000000000004', '11222333000181')
) AS d(id, cnpj)
JOIN companies c ON c.cnpj = d.cnpj AND c.company_type = 'trucking' AND c.tenant_id = '11111111-1111-1111-1111-111111111111'
ON CONFLICT DO NOTHING;

-- Veículos e carretas
INSERT INTO vehicles (id, tenant_id, company_id, plate, renavam, vehicle_type, status)
SELECT v.id::uuid, '11111111-1111-1111-1111-111111111111', c.id, v.plate, v.renavam, v.vtype, v.status
FROM (VALUES
  ('e0000000-0000-0000-0000-000000000001', 'ABC1D23', '34975154650', 'tractor', 'active',  '11222333000181'),
  ('e0000000-0000-0000-0000-000000000002', 'RIO2A18', '11494397948', 'truck',   'blocked', '61198164000160')
) AS v(id, plate, renavam, vtype, status, cnpj)
LEFT JOIN companies c ON c.cnpj = v.cnpj AND c.company_type = 'trucking' AND c.tenant_id = '11111111-1111-1111-1111-111111111111'
ON CONFLICT (id) DO NOTHING;

INSERT INTO trailers (id, tenant_id, company_id, plate, renavam, trailer_type)
SELECT v.id::uuid, '11111111-1111-1111-1111-111111111111', c.id, v.plate, v.renavam, v.ttype
FROM (VALUES
  ('e1000000-0000-0000-0000-000000000001', 'QWE4R56', '50657619937', 'chassis_40', '11222333000181'),
  ('e1000000-0000-0000-0000-000000000002', 'SID3B45', NULL,          'sider',      '11222333000181')
) AS v(id, plate, renavam, ttype, cnpj)
LEFT JOIN companies c ON c.cnpj = v.cnpj AND c.company_type = 'trucking' AND c.tenant_id = '11111111-1111-1111-1111-111111111111'
ON CONFLICT (id) DO NOTHING;

INSERT INTO vehicle_certificates (id, tenant_id, vehicle_id, trailer_id, cert_type, number, valid_until)
VALUES
 ('ec000000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'e0000000-0000-0000-0000-000000000001', NULL, 'CRLV', '2026/123456', current_date + 20),
 ('ec000000-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111', 'e0000000-0000-0000-0000-000000000001', NULL, 'ANTT', '045123987',   current_date + 300),
 ('ec000000-0000-0000-0000-000000000003', '11111111-1111-1111-1111-111111111111', NULL, 'e1000000-0000-0000-0000-000000000001', 'CRLV', '2026/654321', current_date + 200)
ON CONFLICT (id) DO NOTHING;
UPDATE vehicles SET crlv_expires_on = current_date + 20 WHERE id = 'e0000000-0000-0000-0000-000000000001' AND crlv_expires_on IS NULL;

-- ---------------------------------------------------------------------
-- Cadastros da operação (migração 011)
-- ---------------------------------------------------------------------
INSERT INTO facility_areas (id, tenant_id, facility_id, code, name, area_type, lanes, status, status_reason)
VALUES
 ('a0000000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'GATE-IN-1',  'Gate de entrada principal', 'gate_in',  4, 'available', NULL),
 ('a0000000-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'GATE-OUT-1', 'Gate de saída',             'gate_out', 3, 'available', NULL),
 ('a0000000-0000-0000-0000-000000000003', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'BAL-01',     'Balança rodoviária',        'scale',    1, 'available', NULL),
 ('a0000000-0000-0000-0000-000000000004', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'PAT-A',      'Pátio A – exportação',      'yard_block', NULL, 'available', NULL),
 ('a0000000-0000-0000-0000-000000000005', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'PAT-B',      'Pátio B – importação',      'yard_block', NULL, 'maintenance', 'Repavimentação até sexta'),
 ('a0000000-0000-0000-0000-000000000006', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000002', 'DOCA-01',    'Doca 1',                    'dock',     1, 'available', NULL),
 ('a0000000-0000-0000-0000-000000000007', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000002', 'DOCA-02',    'Doca 2',                    'dock',     1, 'in_use', NULL),
 ('a0000000-0000-0000-0000-000000000008', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000002', 'ARM-1',      'Armazém 1',                 'warehouse', NULL, 'available', NULL),
 ('a0000000-0000-0000-0000-000000000009', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'LINHA-1',    'Feixe ferroviário',         'rail_yard', NULL, 'available', NULL),
 ('a0000000-0000-0000-0000-00000000000a', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'PAT-C',      'Pátio C – importação',      'yard_block', NULL, 'available', NULL)
ON CONFLICT (id) DO NOTHING;

INSERT INTO storage_units (id, tenant_id, facility_id, area_id, code, unit_type, capacity, uom, status)
VALUES
 ('b5000000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000002', 'a0000000-0000-0000-0000-000000000008', 'A1-R01-N1', 'warehouse_location', 24, 'pallet', 'active'),
 ('b5000000-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000002', 'a0000000-0000-0000-0000-000000000008', 'A1-R01-N2', 'warehouse_location', 24, 'pallet', 'active'),
 ('b5000000-0000-0000-0000-000000000003', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000004', 'A-01',      'yard_slot', 30, 'teu', 'active'),
 ('b5000000-0000-0000-0000-000000000004', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-00000000000a', 'C-01',      'yard_slot', 40, 'teu', 'active'),
 ('b5000000-0000-0000-0000-000000000005', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-00000000000a', 'C-02',      'yard_slot', 40, 'teu', 'active'),
 ('b5000000-0000-0000-0000-000000000006', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-00000000000a', 'C-03',      'yard_slot', 40, 'teu', 'active'),
 ('b5000000-0000-0000-0000-000000000007', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-00000000000a', 'C-04',      'yard_slot', 40, 'teu', 'active')
ON CONFLICT (id) DO NOTHING;

INSERT INTO equipment (id, tenant_id, facility_id, area_id, code, equipment_type, mode, nominal_rate, rate_uom, status, tos_ref)
VALUES
 ('e9000000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000003', 'BAL-RODO-1', 'weighbridge',   NULL,   NULL, NULL,      'available', 'SCALE01'),
 ('e9000000-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000004', 'RS-01',      'reach_stacker', 'both', 25,   'moves/h', 'in_use',    'RS01'),
 ('e9000000-0000-0000-0000-000000000003', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000002', 'a0000000-0000-0000-0000-000000000006', 'EMP-01',     'forklift',      'both', NULL, NULL,      'maintenance', NULL)
ON CONFLICT (id) DO NOTHING;

INSERT INTO vessels (id, tenant_id, name, imo_number, vessel_type, flag, loa_m) VALUES
 ('fe000000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'MSC AURORA',      '9839131', 'container', 'PA', 366),
 ('fe000000-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111', 'MAERSK SANTANA',  '9476202', 'container', 'DK', 299.9),
 ('fe000000-0000-0000-0000-000000000003', '11111111-1111-1111-1111-111111111111', 'GRANDE AMBURGO',  '9611553', 'roro',      'IT', 236)
ON CONFLICT (id) DO NOTHING;

INSERT INTO blocklist_entries (id, tenant_id, driver_id, vehicle_id, company_id, facility_id, reason, starts_at, ends_at)
VALUES
 ('b1000000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'd0000000-0000-0000-0000-000000000005', NULL, NULL, NULL,
  'Documentação reprovada e conduta inadequada no gate em 12/11.', now() - interval '10 days', NULL),
 ('b1000000-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111', NULL, 'e0000000-0000-0000-0000-000000000002', NULL, 'f1111111-0000-0000-0000-000000000001',
  'CRLV vencido – liberar após regularização.', now() - interval '2 days', now() + interval '28 days')
ON CONFLICT (id) DO NOTHING;

INSERT INTO locomotives (id, tenant_id, operator_company_id, number, model, power_hp, status)
SELECT 'c0c00000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', c.id, '9102', 'AC44i', 4400, 'active'
FROM companies c WHERE c.cnpj = '02558157000162' AND c.tenant_id = '11111111-1111-1111-1111-111111111111'
ON CONFLICT (id) DO NOTHING;

INSERT INTO rail_tracks (id, tenant_id, facility_id, area_id, code, name, purpose, usable_length_m, max_wagons, gauge, status)
VALUES
 ('7a000000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000009', 'L1', 'Linha 1 – recepção',  'reception',         820, 40, 'broad', 'active'),
 ('7a000000-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000009', 'L2', 'Linha 2 – contêineres', 'container_loading', 640, 30, 'broad', 'active')
ON CONFLICT (id) DO NOTHING;

INSERT INTO wagons (id, tenant_id, number, wagon_type_id, owner_company_id, tare_t, status)
SELECT 'a9000000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'PQD 001234-5', wt.id, c.id, 22.5, 'available'
FROM wagon_types wt, companies c
WHERE wt.tenant_id = '11111111-1111-1111-1111-111111111111' AND wt.code = 'PQD'
  AND c.cnpj = '02558157000162' AND c.tenant_id = '11111111-1111-1111-1111-111111111111'
ON CONFLICT (id) DO NOTHING;

INSERT INTO compliance_requirements (id, tenant_id, req_type, title, content, validity_days, active) VALUES
 ('c9000000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'terms', 'Regras de circulação no terminal',
  '{"text": "Velocidade máxima de 20 km/h. Uso obrigatório de colete, capacete e botina fora da cabine. Proibido transitar a pé no pátio."}', 365, true),
 ('c9000000-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111', 'video', 'Vídeo de integração de segurança',
  '{"url": "https://exemplo.docka.dev/videos/integracao.mp4"}', 365, true)
ON CONFLICT (id) DO NOTHING;

INSERT INTO tariffs (id, tenant_id, charge_type, amount, currency, valid_from) VALUES
 ('7f000000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'no_show',     150.00, 'BRL', '2026-01-01'),
 ('7f000000-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111', 'booking_fee',  35.00, 'BRL', '2026-01-01')
ON CONFLICT (id) DO NOTHING;

-- ---------------------------------------------------------------------
-- Programação de navios (migração 012)
-- ---------------------------------------------------------------------
INSERT INTO companies (tenant_id, company_type, legal_name, trade_name, cnpj, city, uf, status, scac_code)
VALUES ('11111111-1111-1111-1111-111111111111', 'shipping_line', 'Atlântico Sul Navegação S.A.', 'Atlântico Sul', '34720246000150', 'Rio de Janeiro', 'RJ', 'active', 'ATSU')
ON CONFLICT DO NOTHING;

INSERT INTO facility_areas (id, tenant_id, facility_id, code, name, area_type, status, length_m, bollard_first, bollard_last) VALUES
 ('a0000000-0000-0000-0000-0000000000c1', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'BERCO-1', 'Berço 1', 'quay', 'available', 360, 1, 20),
 ('a0000000-0000-0000-0000-0000000000c2', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'BERCO-2', 'Berço 2', 'quay', 'available', 320, 21, 38)
ON CONFLICT (id) DO NOTHING;

INSERT INTO shipping_services (id, tenant_id, code, name, operator_company_id, rotation)
SELECT '5e000000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'SAEC', 'South America East Coast', c.id,
       'BRSSZ BRPNG BRITJ ARBUE UYMVD BRRIG BRSSZ'
  FROM companies c WHERE c.cnpj = '34028316000103' AND c.tenant_id = '11111111-1111-1111-1111-111111111111'
ON CONFLICT (id) DO NOTHING;

-- 4 escalas em fases diferentes, com horários relativos a hoje
INSERT INTO vessel_visits (id, tenant_id, facility_id, vessel_id, visit_ref, classification, shipping_line_id, service_id,
                           voyage_in, voyage_out, phase, eta, etb, etd, ata, atd, start_work_at,
                           begin_receive_at, empty_pickup_at, dry_cutoff_at, reefer_cutoff_at, vgm_cutoff_at, doc_cutoff_at, begin_delivery_at, first_free_day)
SELECT x.id::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', x.vessel::uuid, x.ref, 'deepsea',
       c.id, '5e000000-0000-0000-0000-000000000001', x.vin, x.vout, x.phase,
       now() + x.eta, now() + x.eta + interval '4 hours', now() + x.etd,
       CASE WHEN x.arrived THEN now() + x.eta END, CASE WHEN x.departed THEN now() + x.etd END,
       CASE WHEN x.arrived THEN now() + x.eta + interval '5 hours' END,
       now() + x.eta - interval '6 days', now() + x.eta - interval '7 days', now() + x.eta - interval '1 day',
       now() + x.eta - interval '20 hours', now() + x.eta - interval '2 days', now() + x.eta - interval '3 days',
       now() + x.eta + interval '12 hours', (now() + x.eta + interval '1 day')::date
  FROM (VALUES
    ('7e000000-0000-0000-0000-000000000001', 'fe000000-0000-0000-0000-000000000001', 'MSCA451S', '451N', '451S', 'working',  interval '-14 hours', interval '18 hours', true,  false),
    ('7e000000-0000-0000-0000-000000000002', 'fe000000-0000-0000-0000-000000000002', 'MAES612S', '612N', '612S', 'inbound',  interval '30 hours',  interval '58 hours', false, false),
    ('7e000000-0000-0000-0000-000000000003', 'fe000000-0000-0000-0000-000000000003', 'GRAN027E', '027W', '027E', 'created',  interval '4 days',    interval '5 days',   false, false),
    ('7e000000-0000-0000-0000-000000000004', 'fe000000-0000-0000-0000-000000000002', 'MAES598S', '598N', '598S', 'departed', interval '-6 days',   interval '-4 days',  true,  true)
  ) AS x(id, vessel, ref, vin, vout, phase, eta, etd, arrived, departed)
  JOIN companies c ON c.cnpj = '34028316000103' AND c.tenant_id = '11111111-1111-1111-1111-111111111111'
ON CONFLICT (id) DO NOTHING;

-- a MAERSK SANTANA 612S é compartilhada (VSA): Atlântico Sul com viagem e cutoff próprios
INSERT INTO vessel_visit_lines (tenant_id, vessel_visit_id, line_company_id, in_voyage, out_voyage, dry_cutoff_at)
SELECT '11111111-1111-1111-1111-111111111111', '7e000000-0000-0000-0000-000000000002', c.id, x.vin, x.vout, x.cut
  FROM (VALUES ('34028316000103', '612N', '612S', NULL::timestamptz),
               ('34720246000150', 'AS12N', 'AS12S', now() + interval '12 hours')) AS x(cnpj, vin, vout, cut)
  JOIN companies c ON c.cnpj = x.cnpj AND c.tenant_id = '11111111-1111-1111-1111-111111111111'
ON CONFLICT DO NOTHING;

INSERT INTO vessel_berthings (tenant_id, vessel_visit_id, quay_area_id, sequence, side_to, bollard_fore, bollard_aft, berth_eta, berth_etd, berth_ata, berth_atd)
SELECT '11111111-1111-1111-1111-111111111111', x.visit::uuid, x.quay::uuid, 1, x.side, x.bf, x.ba,
       v.etb, v.etd, CASE WHEN v.ata IS NOT NULL THEN v.ata + interval '3 hours' END, v.atd
  FROM (VALUES ('7e000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-0000000000c1', 'starboard', 3, 17),
               ('7e000000-0000-0000-0000-000000000002', 'a0000000-0000-0000-0000-0000000000c2', 'port', 22, 34),
               ('7e000000-0000-0000-0000-000000000003', 'a0000000-0000-0000-0000-0000000000c1', 'port', 5, 15),
               ('7e000000-0000-0000-0000-000000000004', 'a0000000-0000-0000-0000-0000000000c2', 'port', 22, 35)) AS x(visit, quay, side, bf, ba)
  JOIN vessel_visits v ON v.id = x.visit::uuid
ON CONFLICT DO NOTHING;

-- ---------------------------------------------------------------------
-- Janelas do gate (migração 013): modelo semanal do STS01, uma restrição, uma janela fechada e agendamentos
-- ---------------------------------------------------------------------
INSERT INTO slot_templates (id, tenant_id, facility_id, operation_type_id, weekdays, start_time, end_time, slot_minutes, capacity, priority_reserved, valid_from)
SELECT x.id::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', o.id, x.days::smallint[], x.st::time, x.en::time, 60, x.cap, x.prio, current_date - 30
  FROM (VALUES ('51000000-0000-0000-0000-000000000001', 'IMP_FULL',     '{1,2,3,4,5,6}', '06:00', '22:00', 24, 2),
               ('51000000-0000-0000-0000-000000000002', 'EXP_FULL',     '{1,2,3,4,5,6}', '06:00', '22:00', 20, 2),
               ('51000000-0000-0000-0000-000000000003', 'EMPTY_PICKUP', '{1,2,3,4,5,6}', '06:00', '22:00', 16, 0),
               ('51000000-0000-0000-0000-000000000004', 'EMPTY_RETURN', '{1,2,3,4,5,6}', '06:00', '22:00', 16, 0),
               ('51000000-0000-0000-0000-000000000005', 'BREAKBULK_IN', '{1,2,3,4,5,6}', '07:00', '19:00',  8, 0),
               ('51000000-0000-0000-0000-000000000006', 'CFS_STUFF',    '{1,2,3,4,5}',   '07:00', '19:00',  6, 0),
               ('51000000-0000-0000-0000-000000000007', 'IMP_FULL',     '{0}',           '06:00', '18:00', 12, 0),
               ('51000000-0000-0000-0000-000000000008', 'EXP_FULL',     '{0}',           '06:00', '18:00', 12, 0)
       ) AS x(id, code, days, st, en, cap, prio)
  JOIN operation_types o ON o.code = x.code AND o.tenant_id = '11111111-1111-1111-1111-111111111111'
ON CONFLICT (id) DO NOTHING;

SELECT * FROM sync_time_slots('f1111111-0000-0000-0000-000000000001', current_date, current_date + 30);

INSERT INTO capacity_constraints (id, tenant_id, facility_id, operation_type_id, period, constraint_type, value, reason)
SELECT '52000000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', o.id,
       tstzrange((current_date + time '14:00') AT TIME ZONE 'America/Sao_Paulo', (current_date + time '16:00') AT TIME ZONE 'America/Sao_Paulo'),
       'capacity_reduction', 12, 'Manutenção do RTG na quadra B'
  FROM operation_types o WHERE o.code = 'IMP_FULL' AND o.tenant_id = '11111111-1111-1111-1111-111111111111'
ON CONFLICT (id) DO NOTHING;

UPDATE time_slots s SET status = 'closed', closed_reason = 'Almoço da equipe do armazém', closed_at = now()
  FROM operation_types o
 WHERE o.id = s.operation_type_id AND o.code IN ('BREAKBULK_IN', 'CFS_STUFF')
   AND s.facility_id = 'f1111111-0000-0000-0000-000000000001'
   AND s.starts_at = (current_date + time '12:00') AT TIME ZONE 'America/Sao_Paulo';

-- mais transportadoras, com motorista e cavalo próprios (para a grade e a lista de agendamentos)
INSERT INTO companies (tenant_id, company_type, legal_name, trade_name, cnpj, city, uf, status, rntrc) VALUES
 ('11111111-1111-1111-1111-111111111111', 'trucking', 'Rodolog Sul Transportes Ltda.',  'Rodolog Sul',     '45120378000167', 'Cubatão',  'SP', 'active', '051230987'),
 ('11111111-1111-1111-1111-111111111111', 'trucking', 'TransCais Logística Ltda.',      'TransCais',       '58291034000162', 'Guarujá',  'SP', 'active', '062340198'),
 ('11111111-1111-1111-1111-111111111111', 'trucking', 'Litoral Express Cargas Ltda.',   'Litoral Express', '63014492000194', 'São Vicente', 'SP', 'active', '073450219')
ON CONFLICT DO NOTHING;
INSERT INTO drivers (id, tenant_id, full_name, nationality, cpf, id_document_type, id_document_number, id_document_country,
                     phone, cnh_number, cnh_category, cnh_expires_on, license_country, identity_status, status, approved_at, locale)
VALUES
 ('d0000000-0000-0000-0000-000000000007', '11111111-1111-1111-1111-111111111111', 'Carlos Mendes',  'BR', '41278536035', 'CPF', '41278536035', 'BR', '(13) 99707-1107', '70412345678', 'E', current_date + 610, 'BR', 'verified', 'active', now(), 'pt-BR'),
 ('d0000000-0000-0000-0000-000000000008', '11111111-1111-1111-1111-111111111111', 'Luís Fernandes', 'BR', '52931684791', 'CPF', '52931684791', 'BR', '(13) 99708-2208', '80512345679', 'E', current_date + 820, 'BR', 'verified', 'active', now(), 'pt-BR'),
 ('d0000000-0000-0000-0000-000000000009', '11111111-1111-1111-1111-111111111111', 'Paulo Lima',     'BR', '63810429589', 'CPF', '63810429589', 'BR', '(13) 99709-3309', '90612345670', 'E', current_date + 300, 'BR', 'verified', 'active', now(), 'pt-BR')
ON CONFLICT (id) DO NOTHING;
INSERT INTO driver_companies (driver_id, company_id)
SELECT d.id::uuid, c.id FROM (VALUES
  ('d0000000-0000-0000-0000-000000000007', '45120378000167'),
  ('d0000000-0000-0000-0000-000000000008', '58291034000162'),
  ('d0000000-0000-0000-0000-000000000009', '63014492000194'),
  ('d0000000-0000-0000-0000-000000000002', '63014492000194')
) AS d(id, cnpj)
JOIN companies c ON c.cnpj = d.cnpj AND c.tenant_id = '11111111-1111-1111-1111-111111111111'
ON CONFLICT DO NOTHING;
INSERT INTO vehicles (id, tenant_id, company_id, plate, vehicle_type, status)
SELECT v.id::uuid, '11111111-1111-1111-1111-111111111111', c.id, v.plate, 'tractor', 'active'
FROM (VALUES ('e0000000-0000-0000-0000-000000000011', 'RKT2C18', '45120378000167'),
             ('e0000000-0000-0000-0000-000000000012', 'QWE3C27', '58291034000162'),
             ('e0000000-0000-0000-0000-000000000013', 'FJB4C36', '63014492000194'),
             ('e0000000-0000-0000-0000-000000000014', 'GHN5C45', '11222333000181')) AS v(id, plate, cnpj)
JOIN companies c ON c.cnpj = v.cnpj AND c.tenant_id = '11111111-1111-1111-1111-111111111111'
ON CONFLICT DO NOTHING;
INSERT INTO trailers (id, tenant_id, company_id, plate, trailer_type)
SELECT v.id::uuid, '11111111-1111-1111-1111-111111111111', c.id, v.plate, 'chassis_40'
FROM (VALUES ('e1000000-0000-0000-0000-000000000011', 'DKP9A11', '45120378000167'),
             ('e1000000-0000-0000-0000-000000000012', 'FTR2B44', '58291034000162'),
             ('e1000000-0000-0000-0000-000000000013', 'LKM7C02', '63014492000194')) AS v(id, plate, cnpj)
JOIN companies c ON c.cnpj = v.cnpj AND c.tenant_id = '11111111-1111-1111-1111-111111111111'
ON CONFLICT DO NOTHING;

SELECT set_config('app.event_source', 'system', false);

-- agendamentos de hoje e amanhã: mais cheios no pico (8–11h e 14–17h)
WITH pool AS (
    SELECT (SELECT array_agg(id ORDER BY legal_name) FROM companies
             WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND company_type = 'trucking' AND status = 'active') AS carriers
), s AS (
    SELECT v.id, v.tenant_id, v.facility_id, v.starts_at, o.code, v.effective_capacity AS cap,
           extract(hour FROM v.starts_at AT TIME ZONE 'America/Sao_Paulo')::int AS h,
           ((extract(hour FROM v.starts_at AT TIME ZONE 'America/Sao_Paulo')::int * 37 + ascii(o.code) * 13
             + ascii(substr(o.code, strpos(o.code, '_') + 1)) * 7 + extract(day FROM v.starts_at)::int * 11) % 23) / 23.0 AS seed
      FROM v_time_slots v JOIN operation_types o ON o.id = v.operation_type_id
     WHERE v.facility_id = 'f1111111-0000-0000-0000-000000000001'
       AND v.starts_at >= current_date::timestamp AT TIME ZONE 'America/Sao_Paulo'
       AND v.starts_at <  (current_date + 2)::timestamp AT TIME ZONE 'America/Sao_Paulo'
), n AS (
    SELECT s.*, LEAST(cap, GREATEST(0, round(cap * (CASE WHEN h BETWEEN 8 AND 11 OR h BETWEEN 14 AND 17 THEN 0.9
                                                         WHEN h < 7 OR h > 19 THEN 0.35 ELSE 0.62 END - 0.2 + seed * 0.45))))::int AS qty
      FROM s
)
INSERT INTO appointments (tenant_id, facility_id, slot_id, reference, company_id, driver_id, vehicle_id, is_priority, status, eta, created_via)
SELECT n.tenant_id, n.facility_id, n.id,
       'AG-' || to_char(n.starts_at AT TIME ZONE 'America/Sao_Paulo', 'DDHH24') || left(n.code, 1) || substr(n.code, strpos(n.code, '_') + 1, 1) || lpad(g::text, 2, '0'),
       k.company_id,
       (SELECT dc.driver_id FROM driver_companies dc JOIN drivers dr ON dr.id = dc.driver_id AND dr.status = 'active'
         WHERE dc.company_id = k.company_id ORDER BY dc.driver_id
        OFFSET g % GREATEST(1, (SELECT count(*) FROM driver_companies x WHERE x.company_id = k.company_id)) LIMIT 1),
       (SELECT ve.id FROM vehicles ve WHERE ve.company_id = k.company_id AND ve.status = 'active' ORDER BY ve.plate LIMIT 1),
       g = 1 AND n.code = 'EXP_FULL',
       CASE WHEN n.starts_at + interval '1 hour' < now() THEN CASE WHEN g % 9 = 0 THEN 'no_show' ELSE 'completed' END
            WHEN n.starts_at < now() THEN CASE WHEN g % 3 = 0 THEN 'in_process' ELSE 'arrived' END
            WHEN n.starts_at < now() + interval '2 hours' THEN (ARRAY['confirmed', 'en_route', 'en_route', 'confirmed'])[1 + g % 4]
            ELSE 'confirmed' END,
       n.starts_at + make_interval(mins => (g * 7) % 50), 'web'
  FROM n CROSS JOIN pool p CROSS JOIN generate_series(1, n.qty) g
 CROSS JOIN LATERAL (SELECT p.carriers[1 + (g + n.h) % cardinality(p.carriers)] AS company_id) k
ON CONFLICT DO NOTHING;

-- QR Code dos agendamentos de exemplo
UPDATE appointments SET qr_token = md5(id::text || reference) WHERE qr_token IS NULL AND reference LIKE 'AG-%';

INSERT INTO appointment_items (tenant_id, appointment_id, operation_type_id, item_kind, container_number, iso_type, cargo_description, packages, vessel_visit_id)
SELECT a.tenant_id, a.id, s.operation_type_id,
       CASE WHEN o.code LIKE 'EMPTY%' THEN 'empty_container' WHEN o.cargo_kind = 'container' THEN 'container' ELSE 'cargo_lot' END,
       CASE WHEN o.cargo_kind = 'container'
            THEN (CASE o.code WHEN 'IMP_FULL' THEN 'MSKU' WHEN 'EXP_FULL' THEN 'MSCU' ELSE 'TGHU' END) || lpad((abs(hashtext(a.reference)) % 10000000)::text, 7, '0') END,
       CASE WHEN o.cargo_kind = 'container' THEN (ARRAY['45G1', '22G1', '45R1'])[1 + abs(hashtext(a.reference)) % 3] END,
       CASE WHEN o.cargo_kind <> 'container' THEN 'Lote ' || (300 + abs(hashtext(a.reference)) % 600) END,
       CASE WHEN o.cargo_kind <> 'container' THEN 10 + abs(hashtext(a.reference)) % 40 END,
       CASE WHEN o.code = 'EXP_FULL' THEN '7e000000-0000-0000-0000-000000000002'::uuid END
  FROM appointments a
  JOIN time_slots s ON s.id = a.slot_id
  JOIN operation_types o ON o.id = s.operation_type_id
 WHERE a.reference LIKE 'AG-%' AND a.tenant_id = '11111111-1111-1111-1111-111111111111'
   AND NOT EXISTS (SELECT 1 FROM appointment_items i WHERE i.appointment_id = a.id);

-- ---------------------------------------------------------------------
-- Agendamentos (migração 014): bookings, pátio, bloqueios de carga, integração dos motoristas
-- ---------------------------------------------------------------------
INSERT INTO bookings (id, tenant_id, vessel_visit_id, shipping_line_id, booking_number, shipper_company_id, shipper_name, status, source)
SELECT x.id::uuid, '11111111-1111-1111-1111-111111111111', x.visit::uuid, l.id, x.nbr, sh.id, sh.legal_name, 'active', 'manual'
  FROM (VALUES ('b0000000-0000-0000-0000-000000000001', '7e000000-0000-0000-0000-000000000002', '34028316000103', 'LAZ612001'),
               ('b0000000-0000-0000-0000-000000000002', '7e000000-0000-0000-0000-000000000002', '34720246000150', 'ATS612010'),
               ('b0000000-0000-0000-0000-000000000003', '7e000000-0000-0000-0000-000000000003', '34028316000103', 'LAZ027050'),
               ('b0000000-0000-0000-0000-000000000004', '7e000000-0000-0000-0000-000000000001', '34028316000103', 'LAZ451099')) AS x(id, visit, cnpj, nbr)
  JOIN companies l ON l.cnpj = x.cnpj AND l.tenant_id = '11111111-1111-1111-1111-111111111111'
  LEFT JOIN companies sh ON sh.legal_name LIKE 'Café São Bento%' AND sh.tenant_id = '11111111-1111-1111-1111-111111111111'
ON CONFLICT (id) DO NOTHING;

INSERT INTO booking_lines (tenant_id, booking_id, pod_unlocode, iso_type, cargo_kind, quantity, is_reefer, commodity)
SELECT '11111111-1111-1111-1111-111111111111', x.b::uuid, x.pod, x.iso, 'container', x.q, x.reefer, x.comm
  FROM (VALUES ('b0000000-0000-0000-0000-000000000001', 'NLRTM', '45G1', 20, false, 'Café em grãos'),
               ('b0000000-0000-0000-0000-000000000001', 'NLRTM', '45R1', 4,  true,  'Frutas'),
               ('b0000000-0000-0000-0000-000000000002', 'DEHAM', '22G1', 10, false, 'Peças automotivas'),
               ('b0000000-0000-0000-0000-000000000003', 'BEANR', '45G1', 12, false, 'Café em grãos'),
               ('b0000000-0000-0000-0000-000000000004', 'NLRTM', '45G1', 6,  false, 'Suco concentrado')) AS x(b, pod, iso, q, reefer, comm)
 WHERE NOT EXISTS (SELECT 1 FROM booking_lines bl WHERE bl.booking_id = x.b::uuid);

-- ---------------------------------------------------------------------
-- Navios e bookings: carteira de exportação da MAERSK SANTANA (MAES612S) e da GRANDE (GRAN027E)
-- k = 1 é o LAZ612001 acima; k = 2..16 são novos. 5 e 10 ficam completos, 7 excedente, 13 cancelado, 13..16 sem entrada.
-- ---------------------------------------------------------------------
INSERT INTO bookings (id, tenant_id, vessel_visit_id, shipping_line_id, booking_number, shipper_company_id, shipper_name, status, source)
SELECT ('b0000000-0000-0000-0001-' || lpad(x.k::text, 12, '0'))::uuid, '11111111-1111-1111-1111-111111111111', x.visit::uuid, l.id,
       x.nbr, CASE WHEN x.sh IS NULL THEN sh.id END, COALESCE(x.sh, sh.legal_name), x.st, 'manual'
  FROM (VALUES (2,  '7e000000-0000-0000-0000-000000000002', 'LAZ612002', NULL, 'active'),
               (3,  '7e000000-0000-0000-0000-000000000002', 'LAZ612003', 'Cooperativa Agroindustrial do Litoral', 'active'),
               (4,  '7e000000-0000-0000-0000-000000000002', 'ATS612004', 'Frutas do Vale Exportação', 'active'),
               (5,  '7e000000-0000-0000-0000-000000000002', 'LAZ612005', NULL, 'active'),
               (6,  '7e000000-0000-0000-0000-000000000002', 'LAZ612006', 'Madeiras Guaraqueçaba', 'active'),
               (7,  '7e000000-0000-0000-0000-000000000002', 'LAZ612007', 'Autopeças Paranaguá', 'active'),
               (8,  '7e000000-0000-0000-0000-000000000002', 'ATS612008', NULL, 'active'),
               (9,  '7e000000-0000-0000-0000-000000000002', 'LAZ612009', 'Frutas do Vale Exportação', 'active'),
               (10, '7e000000-0000-0000-0000-000000000002', 'LAZ612010', 'Cooperativa Agroindustrial do Litoral', 'active'),
               (11, '7e000000-0000-0000-0000-000000000002', 'LAZ612011', NULL, 'active'),
               (12, '7e000000-0000-0000-0000-000000000002', 'ATS612012', 'Madeiras Guaraqueçaba', 'active'),
               (13, '7e000000-0000-0000-0000-000000000002', 'LAZ612013', NULL, 'cancelled'),
               (14, '7e000000-0000-0000-0000-000000000002', 'LAZ612014', 'Autopeças Paranaguá', 'active'),
               (15, '7e000000-0000-0000-0000-000000000002', 'LAZ612015', 'Frutas do Vale Exportação', 'active'),
               (16, '7e000000-0000-0000-0000-000000000002', 'ATS612016', NULL, 'active'),
               (21, '7e000000-0000-0000-0000-000000000003', 'LAZ027051', 'Cooperativa Agroindustrial do Litoral', 'active'),
               (22, '7e000000-0000-0000-0000-000000000003', 'ATS027052', 'Frutas do Vale Exportação', 'active')) AS x(k, visit, nbr, sh, st)
  JOIN companies l ON l.cnpj = CASE WHEN x.nbr LIKE 'ATS%' THEN '34720246000150' ELSE '34028316000103' END
                  AND l.tenant_id = '11111111-1111-1111-1111-111111111111'
  LEFT JOIN companies sh ON sh.legal_name LIKE 'Café São Bento%' AND sh.tenant_id = '11111111-1111-1111-1111-111111111111'
ON CONFLICT (id) DO NOTHING;

INSERT INTO booking_lines (tenant_id, booking_id, pod_unlocode, iso_type, cargo_kind, quantity, is_reefer, commodity)
SELECT '11111111-1111-1111-1111-111111111111', ('b0000000-0000-0000-0001-' || lpad(x.k::text, 12, '0'))::uuid, x.pod, x.iso, 'container', x.q,
       x.iso LIKE '_5R_' OR x.iso LIKE '_2R_', x.comm
  FROM (VALUES (2, 'DEHAM', '22G1', 1, 'Peças automotivas'),  (3, 'BEANR', '45G1', 1, 'Café em grãos'),
               (4, 'ESVLC', '45R1', 1, 'Frutas'),             (5, 'NLRTM', '45G1', 1, 'Café em grãos'),
               (6, 'BEANR', '22G1', 1, 'Madeira serrada'),    (7, 'DEHAM', '22G1', 1, 'Peças automotivas'),
               (8, 'ESVLC', '45G1', 1, 'Café em grãos'),      (9, 'BEANR', '45R1', 1, 'Frutas'),
               (10, 'NLRTM', '22G1', 1, 'Açúcar ensacado'),   (11, 'DEHAM', '45G1', 1, 'Café em grãos'),
               (12, 'ESVLC', '22G1', 1, 'Madeira serrada'),   (13, 'NLRTM', '45G1', 6, 'Café em grãos'),
               (14, 'BEANR', '42G1', 8, 'Peças automotivas'), (15, 'DEHAM', '45R1', 5, 'Frutas'),
               (16, 'ESVLC', '22G1', 10, 'Madeira serrada'),  (21, 'NLRTM', '22G1', 8, 'Açúcar ensacado'),
               (22, 'ESVLC', '45R1', 4, 'Frutas')) AS x(k, pod, iso, q, comm)
 WHERE NOT EXISTS (SELECT 1 FROM booking_lines bl WHERE bl.booking_id = ('b0000000-0000-0000-0001-' || lpad(x.k::text, 12, '0'))::uuid);

-- contêineres de importação no pátio (vieram da MSC AURORA)
INSERT INTO yard_inventory (tenant_id, facility_id, container_number, iso_type, is_full, storage_unit_id, status, vessel_visit_id, bl_number, gross_weight_kg, arrived_at, tos_unit_ref)
SELECT DISTINCT ON (i.container_number) i.tenant_id, 'f1111111-0000-0000-0000-000000000001', i.container_number, i.iso_type, true,
       ('b5000000-0000-0000-0000-00000000000' || (4 + abs(hashtext(i.container_number)) % 4))::uuid, 'import_full', '7e000000-0000-0000-0000-000000000001',
       'MEDU' || lpad((abs(hashtext(i.container_number)) % 1000000)::text, 6, '0'), 18000 + abs(hashtext(i.container_number)) % 9000,
       now() - interval '2 days', 'U' || abs(hashtext(i.container_number)) % 100000
  FROM appointment_items i JOIN time_slots s ON s.id = (SELECT slot_id FROM appointments WHERE id = i.appointment_id)
  JOIN operation_types o ON o.id = s.operation_type_id AND o.code = 'IMP_FULL'
 WHERE i.container_number IS NOT NULL
   AND (SELECT reference FROM appointments WHERE id = i.appointment_id) ~ '^AG-\d{4}[A-Z]{2}\d{2}$'   -- só os de exemplo
   AND NOT EXISTS (SELECT 1 FROM yard_inventory y WHERE y.container_number = i.container_number);
-- importação que o seed antigo pôs no bloco de exportação vai para o bloco de importação
UPDATE yard_inventory SET storage_unit_id = ('b5000000-0000-0000-0000-00000000000' || (4 + abs(hashtext(container_number)) % 4))::uuid
 WHERE status = 'import_full' AND storage_unit_id = 'b5000000-0000-0000-0000-000000000003';
-- contêineres usados nos testes
INSERT INTO yard_inventory (tenant_id, facility_id, container_number, iso_type, is_full, status, vessel_visit_id, bl_number, arrived_at)
SELECT '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', x.c, '45G1', true, 'import_full', '7e000000-0000-0000-0000-000000000001', x.bl, now() - interval '1 day'
  FROM (VALUES ('MSKU7654328', 'MEDU100001'), ('TGHU8800115', 'MEDU100002'), ('HLXU6612094', 'MEDU100003'), ('MSKU7654333', 'MEDU100004')) AS x(c, bl)
 WHERE NOT EXISTS (SELECT 1 FROM yard_inventory y WHERE y.container_number = x.c);

-- bloqueios de carga: um aduaneiro, um do armador e um de pagamento em agendamentos de amanhã
INSERT INTO cargo_holds (tenant_id, facility_id, container_number, hold_type, source_system, active, applied_at, external_ref)
SELECT DISTINCT ON (x.n) '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', i.container_number, x.t, 'TOS', true, now() - interval '1 day', x.ref
  FROM (VALUES (1, 'customs', 'DI 26/1855090-4'), (2, 'shipping_line', 'Frete em aberto'), (3, 'payment', 'Armazenagem')) AS x(n, t, ref)
  JOIN LATERAL (
        SELECT i.container_number FROM appointments a
          JOIN appointment_items i ON i.appointment_id = a.id
          JOIN time_slots s ON s.id = a.slot_id JOIN operation_types o ON o.id = s.operation_type_id AND o.code = 'IMP_FULL'
         WHERE a.status IN ('confirmed', 'requested') AND s.starts_at > now() + interval '3 hours'
         ORDER BY s.starts_at, a.reference OFFSET x.n * 7 LIMIT 1) i ON true
 WHERE NOT EXISTS (SELECT 1 FROM cargo_holds h WHERE h.external_ref = x.ref);
INSERT INTO cargo_holds (tenant_id, facility_id, container_number, hold_type, source_system, active, applied_at, external_ref)
SELECT '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'TGHU8800115', 'customs', 'TOS', true, now() - interval '1 day', 'Canal vermelho'
 WHERE NOT EXISTS (SELECT 1 FROM cargo_holds WHERE container_number = 'TGHU8800115');
-- exemplo antigo (antes da 014): "aguardando liberação" sem bloqueio volta a confirmado
UPDATE appointments a SET status = 'confirmed'
 WHERE a.status IN ('pending_release', 'requested') AND a.reference ~ '^AG-\d{4}[A-Z]{2}\d{2}$'
   AND NOT EXISTS (SELECT 1 FROM appointment_items i JOIN cargo_holds h ON h.active AND h.container_number = i.container_number
                    WHERE i.appointment_id = a.id);
UPDATE appointments a SET status = 'pending_release'
  FROM appointment_items i
 WHERE i.appointment_id = a.id AND a.status IN ('confirmed', 'requested')
   AND EXISTS (SELECT 1 FROM cargo_holds h WHERE h.active AND h.container_number = i.container_number);

-- motoristas aprovados: integração de segurança feita e Gate Pass do STS01
INSERT INTO driver_compliance (tenant_id, driver_id, requirement_id, requirement_version, completed_at, score, passed, expires_at)
SELECT d.tenant_id, d.id, r.id, r.version, now() - interval '18 days', 100, true, now() - interval '18 days' + make_interval(days => COALESCE(r.validity_days, 365))
  FROM drivers d JOIN compliance_requirements r ON r.tenant_id = d.tenant_id AND r.active AND r.title NOT LIKE 'Termo %'
 WHERE d.id::text LIKE 'd0000000-%' AND d.identity_status = 'verified'
   AND NOT EXISTS (SELECT 1 FROM driver_compliance c WHERE c.driver_id = d.id AND c.requirement_id = r.id);
INSERT INTO gate_passes (tenant_id, driver_id, facility_id, pass_number, valid_from, valid_to, status)
SELECT d.tenant_id, d.id, 'f1111111-0000-0000-0000-000000000001', 'GP-' || right(d.id::text, 6), now() - interval '30 days', now() + interval '335 days', 'active'
  FROM drivers d
 WHERE d.id::text LIKE 'd0000000-%' AND d.identity_status = 'verified'
   AND NOT EXISTS (SELECT 1 FROM gate_passes g WHERE g.driver_id = d.id);

-- ---------------------------------------------------------------------
-- Gate (migração 015): visitas dos caminhões de hoje coerentes com os agendamentos
-- ---------------------------------------------------------------------
-- numeração de documentos (EIR, pesagem…) dos terminais de exemplo
SELECT seed_facility_sequences(f.tenant_id, f.id) FROM facilities f
 WHERE NOT EXISTS (SELECT 1 FROM document_sequences d WHERE d.facility_id = f.id AND d.doc_type = 'eir');

-- lacre esperado e VGM declarado da exportação; lacre dos contêineres de importação no pátio
UPDATE appointment_items i
   SET seal_expected = 'SL' || lpad((abs(hashtext(i.container_number || 's')) % 1000000)::text, 6, '0'),
       vgm_kg = 18000 + abs(hashtext(i.container_number)) % 11000
 WHERE i.vessel_visit_id = '7e000000-0000-0000-0000-000000000002' AND i.container_number IS NOT NULL AND i.seal_expected IS NULL
   AND (SELECT reference FROM appointments WHERE id = i.appointment_id) ~ '^AG-\d{4}[A-Z]{2}\d{2}$';
UPDATE yard_inventory SET seal_number = 'ML' || lpad((abs(hashtext(container_number || 'm')) % 1000000)::text, 6, '0')
 WHERE seal_number IS NULL AND status = 'import_full';

-- seed antigo podia gravar saída "no futuro": traz para agora
UPDATE truck_visits v SET gate_out_at = GREATEST(v.gate_in_at + interval '5 minutes', now() - interval '2 minutes')
  FROM appointments a
 WHERE a.id = v.appointment_id AND a.reference ~ '^AG-\d{4}[A-Z]{2}\d{2}$' AND v.gate_out_at > now();
UPDATE gate_transactions g SET processed_at = v.gate_out_at
  FROM truck_visits v WHERE v.id = g.truck_visit_id AND g.stage = 'gate_out' AND g.processed_at > now();

-- visitas de exemplo de dias anteriores que ficaram abertas: o caminhão saiu (registra entrada e saída)
UPDATE truck_visits v
   SET status = 'completed',
       gate_in_at = COALESCE(v.gate_in_at, v.pre_gate_at + interval '8 minutes'),
       gate_in_lane_id = COALESCE(v.gate_in_lane_id, 'a0000000-0000-0000-0000-000000000001'),
       gate_out_at = COALESCE(v.gate_in_at, v.pre_gate_at + interval '8 minutes') + make_interval(mins => 30 + abs(hashtext(a.reference)) % 50),
       gate_out_lane_id = 'a0000000-0000-0000-0000-000000000002'
  FROM appointments a
 WHERE a.id = v.appointment_id AND a.reference ~ '^AG-\d{4}[A-Z]{2}\d{2}$'
   AND v.status IN ('pre_gate', 'in_yard', 'troubled')
   AND v.pre_gate_at < ((now() AT TIME ZONE 'America/Sao_Paulo')::date)::timestamp AT TIME ZONE 'America/Sao_Paulo';
UPDATE appointments a SET status = 'completed', completed_at = v.gate_out_at
  FROM truck_visits v
 WHERE v.appointment_id = a.id AND v.status = 'completed' AND a.status IN ('arrived', 'in_process')
   AND a.reference ~ '^AG-\d{4}[A-Z]{2}\d{2}$';

-- rodar o seed num dia novo "atualiza o hoje": os agendamentos de exemplo de hoje ganham a situação da hora atual
-- (janela que já passou → concluído ou no-show; janela em andamento → chegou ou no pátio; próximas 2 h → a caminho)
UPDATE appointments a
   SET status = CASE WHEN upper(s.period) < now() THEN CASE WHEN abs(hashtext(a.reference)) % 9 = 0 THEN 'no_show' ELSE 'completed' END
                     WHEN s.starts_at < now() THEN CASE WHEN abs(hashtext(a.reference)) % 3 = 0 THEN 'in_process' ELSE 'arrived' END
                     WHEN s.starts_at < now() + interval '2 hours' AND abs(hashtext(a.reference)) % 2 = 0 THEN 'en_route'
                     ELSE 'confirmed' END,
       no_show_at = CASE WHEN upper(s.period) < now() AND abs(hashtext(a.reference)) % 9 = 0 THEN upper(s.period) + interval '30 minutes' END
  FROM time_slots s
 WHERE s.id = a.slot_id AND a.facility_id = 'f1111111-0000-0000-0000-000000000001'
   AND a.reference ~ '^AG-\d{4}[A-Z]{2}\d{2}$'
   AND a.status IN ('confirmed', 'en_route', 'requested', 'no_show')
   AND s.starts_at >= ((now() AT TIME ZONE 'America/Sao_Paulo')::date)::timestamp AT TIME ZONE 'America/Sao_Paulo'
   AND s.starts_at < now() + interval '2 hours'
   AND NOT EXISTS (SELECT 1 FROM truck_visits v WHERE v.appointment_id = a.id);

-- na fila do pré-gate ficam só os 6 primeiros que chegaram; os outros já entraram
WITH arr AS (
    SELECT a.id, row_number() OVER (ORDER BY s.starts_at, a.reference) AS rn
      FROM appointments a JOIN time_slots s ON s.id = a.slot_id
     WHERE a.status = 'arrived' AND a.facility_id = 'f1111111-0000-0000-0000-000000000001'
       AND NOT EXISTS (SELECT 1 FROM truck_visits v WHERE v.appointment_id = a.id))
UPDATE appointments a SET status = 'in_process' FROM arr WHERE arr.id = a.id AND arr.rn > 6;

INSERT INTO truck_visits (tenant_id, facility_id, appointment_id, company_id, driver_id, vehicle_plate, trailer_plate, arrival_method,
                          pre_gate_at, gate_in_at, gate_out_at, gate_in_lane_id, gate_out_lane_id, status)
SELECT a.tenant_id, a.facility_id, a.id, a.company_id, a.driver_id, ve.plate, tr.plate,
       (ARRAY['qr_scan', 'ocr', 'geofence', 'qr_scan'])[1 + x.h % 4],
       x.pre, x.gin, x.gout,
       CASE WHEN x.gin IS NOT NULL THEN 'a0000000-0000-0000-0000-000000000001'::uuid END,
       CASE WHEN x.gout IS NOT NULL THEN 'a0000000-0000-0000-0000-000000000002'::uuid END,
       CASE a.status WHEN 'arrived' THEN 'pre_gate' WHEN 'in_process' THEN 'in_yard' ELSE 'completed' END
  FROM appointments a
  JOIN time_slots s ON s.id = a.slot_id
  LEFT JOIN vehicles ve ON ve.id = a.vehicle_id
  LEFT JOIN trailers tr ON tr.id = a.trailer_id
  CROSS JOIN LATERAL (SELECT abs(hashtext(a.reference)) AS h) hh
  -- nenhum horário depois de agora: chegada, entrada e saída sempre no passado e em ordem
  CROSS JOIN LATERAL (SELECT LEAST(now() - interval '12 minutes', s.starts_at + make_interval(mins => hh.h % 45) - interval '10 minutes') AS pre) p
  CROSS JOIN LATERAL (SELECT CASE WHEN a.status = 'completed' THEN LEAST(p.pre + make_interval(mins => 30 + hh.h % 50), now() - interval '2 minutes') END AS gout) o
  CROSS JOIN LATERAL (
        SELECT p.pre,
               CASE WHEN a.status IN ('in_process', 'completed')
                    THEN LEAST(p.pre + make_interval(mins => 4 + hh.h % 9), COALESCE(o.gout, now()) - interval '1 minute') END AS gin,
               o.gout, hh.h) x
 WHERE a.facility_id = 'f1111111-0000-0000-0000-000000000001'
   AND a.status IN ('arrived', 'in_process', 'completed')
   AND a.reference ~ '^AG-\d{4}[A-Z]{2}\d{2}$'
   AND NOT EXISTS (SELECT 1 FROM truck_visits v WHERE v.appointment_id = a.id);

UPDATE appointments a SET arrived_at = v.pre_gate_at, completed_at = v.gate_out_at
  FROM truck_visits v WHERE v.appointment_id = a.id AND a.arrived_at IS NULL;

-- passagens pelo gate (entrada e, nas concluídas, saída)
INSERT INTO gate_transactions (tenant_id, truck_visit_id, appointment_item_id, stage, counter_type, container_number, seal_read, seal_ok, result, lane_id, processed_at)
SELECT v.tenant_id, v.id, i.id, 'gate_in', 'standard',
       CASE WHEN o.direction = 'in' THEN i.container_number END,
       CASE WHEN o.direction = 'in' THEN i.seal_expected END, true, 'ok', v.gate_in_lane_id, v.gate_in_at
  FROM truck_visits v JOIN appointment_items i ON i.appointment_id = v.appointment_id
  JOIN operation_types o ON o.id = i.operation_type_id
 WHERE v.gate_in_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM gate_transactions g WHERE g.truck_visit_id = v.id AND g.stage = 'gate_in');
INSERT INTO gate_transactions (tenant_id, truck_visit_id, appointment_item_id, stage, counter_type, container_number, seal_read, seal_ok, result, lane_id, processed_at)
SELECT v.tenant_id, v.id, i.id, 'gate_out', 'standard',
       CASE WHEN o.direction = 'out' THEN i.container_number END, NULL, true, 'ok', v.gate_out_lane_id, v.gate_out_at
  FROM truck_visits v JOIN appointment_items i ON i.appointment_id = v.appointment_id
  JOIN operation_types o ON o.id = i.operation_type_id
 WHERE v.gate_out_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM gate_transactions g WHERE g.truck_visit_id = v.id AND g.stage = 'gate_out');

-- pátio: importação que saiu dá baixa; exportação que entrou passa a constar
UPDATE yard_inventory y SET departed_at = v.gate_out_at, out_truck_visit_id = v.id
  FROM truck_visits v JOIN appointment_items i ON i.appointment_id = v.appointment_id
  JOIN operation_types o ON o.id = i.operation_type_id AND o.code = 'IMP_FULL'
 WHERE v.status = 'completed' AND y.container_number = i.container_number AND y.departed_at IS NULL;
INSERT INTO yard_inventory (tenant_id, facility_id, container_number, iso_type, is_full, status, vessel_visit_id, seal_number, vgm_kg, in_truck_visit_id, arrived_at)
SELECT v.tenant_id, v.facility_id, i.container_number, i.iso_type, true, 'export_full', i.vessel_visit_id, i.seal_expected, i.vgm_kg, v.id, v.gate_in_at
  FROM truck_visits v JOIN appointment_items i ON i.appointment_id = v.appointment_id
  JOIN operation_types o ON o.id = i.operation_type_id AND o.code = 'EXP_FULL'
 WHERE v.gate_in_at IS NOT NULL AND i.container_number IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM yard_inventory y WHERE y.container_number = i.container_number AND y.departed_at IS NULL);

-- ---------------------------------------------------------------------
-- Navios e bookings (no fim: depende das passagens de gate acima)
-- ---------------------------------------------------------------------
-- exportação dos agendamentos de exemplo da MAES612S espalhada pelos bookings 1..12, pelo tipo do contêiner
WITH it AS (
  SELECT i.id, i.iso_type, abs(hashtext(i.container_number)) AS h,
         EXISTS (SELECT 1 FROM gate_transactions g WHERE g.appointment_item_id = i.id AND g.stage = 'gate_in') AS gin
    FROM appointment_items i JOIN appointments a ON a.id = i.appointment_id
   WHERE i.vessel_visit_id = '7e000000-0000-0000-0000-000000000002'
     AND a.reference ~ '^AG-\d{4}[A-Z]{2}\d{2}$'
     AND (i.booking_number IS NULL OR i.booking_number = 'LAZ612001' OR i.booking_number ~ '^(LAZ|ATS)6120\d\d$')
), pick AS (
  SELECT id, CASE
           WHEN gin THEN (CASE iso_type WHEN '45R1' THEN ARRAY[1, 4, 9] WHEN '22G1' THEN ARRAY[2, 6, 7, 10, 12] ELSE ARRAY[1, 3, 5, 8, 11] END)
           ELSE (CASE iso_type WHEN '45R1' THEN ARRAY[1, 4, 9] WHEN '22G1' THEN ARRAY[2, 6, 12] ELSE ARRAY[1, 3, 8, 11] END) END AS c, h
    FROM it
)
UPDATE appointment_items i
   SET booking_number = CASE k WHEN 1 THEN 'LAZ612001' ELSE (CASE WHEN k % 4 = 0 THEN 'ATS6120' ELSE 'LAZ6120' END) || lpad(k::text, 2, '0') END,
       shipping_line_id = NULL
  FROM (SELECT id, c[1 + h % array_length(c, 1)] AS k FROM pick) p
 WHERE i.id = p.id;

-- quantidade em booking: o que vem (recebido + agendado) e mais alguns sem agendamento; 5 e 10 completos, 7 com excedente
WITH n AS (
  SELECT b.id AS booking_id, COALESCE(i.iso_type, '') AS iso,
         count(*) FILTER (WHERE g.gin) AS recv,
         count(*) FILTER (WHERE g.gin OR a.status IN ('requested', 'pending_release', 'confirmed', 'en_route', 'arrived')) AS coming
    FROM bookings b
    JOIN appointment_items i ON i.booking_number = b.booking_number
    JOIN appointments a ON a.id = i.appointment_id
    CROSS JOIN LATERAL (SELECT EXISTS (SELECT 1 FROM gate_transactions g WHERE g.appointment_item_id = i.id AND g.stage = 'gate_in') AS gin) g
   WHERE b.vessel_visit_id = '7e000000-0000-0000-0000-000000000002' AND a.reference ~ '^AG-\d{4}[A-Z]{2}\d{2}$'
   GROUP BY 1, 2
)
UPDATE booking_lines bl
   SET quantity = GREATEST(1, CASE right(bl.booking_id::text, 2)::int
                    WHEN 5 THEN n.recv WHEN 10 THEN n.recv WHEN 7 THEN n.recv - 2
                    ELSE n.coming + 2 + right(bl.booking_id::text, 2)::int % 4 END)
  FROM n
 WHERE bl.booking_id = n.booking_id AND bl.iso_type = n.iso
   AND (bl.booking_id::text LIKE 'b0000000-0000-0000-0001-%' AND right(bl.booking_id::text, 2)::int BETWEEN 2 AND 12
        OR bl.booking_id = 'b0000000-0000-0000-0000-000000000001');

-- ---------------------------------------------------------------------
-- Integrações (migração 016): conectores EDI dos armadores (SFTP do terminal → pasta de troca do Docka)
-- Sem tráfego inventado: os arquivos de exemplo ficam em scripts/edi-exemplos (copiar.sh) e são lidos de verdade.
-- ---------------------------------------------------------------------
INSERT INTO integration_connectors (id, tenant_id, facility_id, name, system_type, protocol, vendor, config, active, stale_after_min)
VALUES ('c1000000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001',
        'Linha Azul · EDI', 'EDI', 'sftp_edi', 'Linha Azul', '{"locode": "BRSSZ"}', true, 1440),
       ('c1000000-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001',
        'Atlântico Sul · EDI', 'EDI', 'sftp_edi', 'Atlântico Sul', '{"locode": "BRSSZ"}', true, 1440)
ON CONFLICT (id) DO NOTHING;

INSERT INTO edi_partners (id, tenant_id, company_id, connector_id, name, unb_sender_id, unb_receiver_id, inbound_types, outbound_types, message_version, inbound_path, outbound_path, active)
SELECT x.id::uuid, '11111111-1111-1111-1111-111111111111', c.id, x.conn::uuid, x.name, x.sender, 'STS01', '{COPARN}', '{CODECO,APERAK}', 'D:00B:UN:SMDG20', x.inp, x.outp, true
  FROM (VALUES ('c2000000-0000-0000-0000-000000000001', 'c1000000-0000-0000-0000-000000000001', 'Linha Azul · EDI', 'LINHAAZUL', '34028316000103', 'linha-azul/entrada', 'linha-azul/saida'),
               ('c2000000-0000-0000-0000-000000000002', 'c1000000-0000-0000-0000-000000000002', 'Atlântico Sul · EDI', 'ATLSUL', '34720246000150', 'atlantico-sul/entrada', 'atlantico-sul/saida'))
       AS x(id, conn, name, sender, cnpj, inp, outp)
  JOIN companies c ON c.cnpj = x.cnpj AND c.tenant_id = '11111111-1111-1111-1111-111111111111'
ON CONFLICT DO NOTHING;

-- ---------------------------------------------------------------------
-- Armazém (migração 017): Armazém 1 – carga solta e CFS no STS01, docas, ruas, câmara fria, área IMO e pátio W
-- ---------------------------------------------------------------------
INSERT INTO companies (tenant_id, company_type, legal_name, trade_name, cnpj, city, uf, status) VALUES
 ('11111111-1111-1111-1111-111111111111', 'cargo_owner', 'Importadora Atlântica Ltda.', 'Importadora Atlântica', '40005310000113', 'Santos', 'SP', 'active'),
 ('11111111-1111-1111-1111-111111111111', 'cargo_owner', 'Metalúrgica Litoral S.A.', 'Metalúrgica Litoral', '40005347000141', 'Santos', 'SP', 'active'),
 ('11111111-1111-1111-1111-111111111111', 'cargo_owner', 'Eletro Brasil Importadora Ltda.', 'Eletro Brasil Import.', '40005384000150', 'Santos', 'SP', 'active'),
 ('11111111-1111-1111-1111-111111111111', 'cargo_owner', 'Agro Cerrado S.A.', 'Agro Cerrado', '40005421000120', 'Santos', 'SP', 'active'),
 ('11111111-1111-1111-1111-111111111111', 'cargo_owner', 'Têxtil Serra Ltda.', 'Têxtil Serra', '40005458000158', 'Santos', 'SP', 'active'),
 ('11111111-1111-1111-1111-111111111111', 'cargo_owner', 'Papel & Celulose Sul S.A.', 'Papel & Celulose Sul', '40005495000166', 'Santos', 'SP', 'active'),
 ('11111111-1111-1111-1111-111111111111', 'cargo_owner', 'Química Baixada Ltda.', 'Química Baixada', '40005532000136', 'Santos', 'SP', 'active'),
 ('11111111-1111-1111-1111-111111111111', 'cargo_owner', 'Frutas do Vale Exportação Ltda.', 'Frutas do Vale', '40005569000164', 'Santos', 'SP', 'active'),
 ('11111111-1111-1111-1111-111111111111', 'cargo_owner', 'Café Planalto Exportadora Ltda.', 'Café Planalto Export.', '40005606000134', 'Santos', 'SP', 'active')
ON CONFLICT DO NOTHING;
INSERT INTO facility_areas (id, tenant_id, facility_id, code, name, area_type, status, status_reason, attrs) VALUES
 ('a0000000-0000-0000-0002-000000000001', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'ARM-W1', 'Armazém 1 – carga solta e CFS', 'warehouse', 'available', NULL, '{"area_m2": 4750}'),
 ('a0000000-0000-0000-0002-000000000002', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'W-D1', 'Doca 1', 'dock', 'available', NULL, '{"kind": "truck", "short": "D1"}'),
 ('a0000000-0000-0000-0002-000000000003', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'W-D2', 'Doca 2', 'dock', 'available', NULL, '{"kind": "truck", "short": "D2"}'),
 ('a0000000-0000-0000-0002-000000000004', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'W-D3', 'Doca 3', 'dock', 'available', NULL, '{"kind": "truck", "short": "D3"}'),
 ('a0000000-0000-0000-0002-000000000005', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'W-D4', 'Doca 4', 'dock', 'available', NULL, '{"kind": "truck", "short": "D4"}'),
 ('a0000000-0000-0000-0002-000000000006', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'W-D5', 'Doca 5', 'dock', 'maintenance', 'Nivelador em manutenção', '{"kind": "truck", "short": "D5"}'),
 ('a0000000-0000-0000-0002-000000000007', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'W-D6', 'Doca 6', 'dock', 'available', NULL, '{"kind": "container", "short": "D6"}'),
 ('a0000000-0000-0000-0002-000000000008', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'W-D7', 'Doca 7', 'dock', 'available', NULL, '{"kind": "container", "short": "D7"}'),
 ('a0000000-0000-0000-0002-000000000009', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'W-D8', 'Doca 8', 'dock', 'available', NULL, '{"kind": "container", "short": "D8"}'),
 ('a0000000-0000-0000-0002-000000000010', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'CF-1', 'Câmara fria CF-1', 'cold_room', 'available', NULL, '{}'),
 ('a0000000-0000-0000-0002-000000000011', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'IMO-1', 'Área IMO', 'imo_area', 'available', NULL, '{}'),
 ('a0000000-0000-0000-0002-000000000012', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'PAT-W', 'Pátio W – reservado ao armazém', 'yard_block', 'available', NULL, '{"reservedFor": "warehouse"}')
ON CONFLICT (id) DO NOTHING;

-- posições: ruas A–F (12 por rua), câmara fria e área IMO; pátio W com 3 filas × 8
INSERT INTO storage_units (id, tenant_id, facility_id, area_id, code, unit_type, capacity, uom, status)
SELECT md5('wh-' || x.code)::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', x.area::uuid, x.code, x.kind, x.cap, x.uom, 'active'
  FROM (SELECT 'RUA-' || r || '-' || lpad(n::text, 2, '0') AS code, 'a0000000-0000-0000-0002-000000000001' AS area, 'warehouse_location' AS kind, 24 AS cap, 'pallet' AS uom
          FROM unnest(ARRAY['A','B','C','D','E','F']) r, generate_series(1, 12) n
        UNION ALL SELECT 'CF-1-' || lpad(n::text, 2, '0'), 'a0000000-0000-0000-0002-000000000010', 'cold_room_location', 12, 'pallet' FROM generate_series(1, 4) n
        UNION ALL SELECT 'IMO-' || lpad(n::text, 2, '0'), 'a0000000-0000-0000-0002-000000000011', 'warehouse_location', 8, 'pallet' FROM generate_series(1, 4) n
        UNION ALL SELECT 'W-' || r || lpad(n::text, 2, '0'), 'a0000000-0000-0000-0002-000000000012', 'yard_slot', 1, 'un'
          FROM unnest(ARRAY['A','B','C']) r, generate_series(1, 8) n) x
ON CONFLICT (facility_id, code) DO NOTHING;

INSERT INTO equipment (tenant_id, facility_id, area_id, code, equipment_type, status)
SELECT '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0002-000000000001', x, 'forklift', 'available'
  FROM unnest(ARRAY['E-01','E-02','E-03','E-04','E-05']) x
ON CONFLICT (facility_id, code) DO NOTHING;

-- trabalhos de exemplo de hoje: num dia novo (ou se não existem) são recriados do zero, com lotes e contêineres do pátio W
DO $wh$
DECLARE today date := (now() AT TIME ZONE 'America/Sao_Paulo')::date;
BEGIN
  IF EXISTS (SELECT 1 FROM warehouse_jobs WHERE id = 'c0000000-0000-0000-0002-000000000001'
              AND (scheduled_at AT TIME ZONE 'America/Sao_Paulo')::date = today) THEN
    RETURN;
  END IF;
  DELETE FROM stock_movements WHERE cargo_lot_id::text LIKE 'e0000000-0000-0000-0002-%' OR warehouse_job_id IN (
    SELECT id FROM warehouse_jobs WHERE id::text LIKE 'c0000000-0000-0000-0002-%' OR yard_inventory_id::text LIKE 'd0000000-0000-0000-0002-%');
  DELETE FROM warehouse_job_lots WHERE cargo_lot_id::text LIKE 'e0000000-0000-0000-0002-%' OR job_id IN (
    SELECT id FROM warehouse_jobs WHERE id::text LIKE 'c0000000-0000-0000-0002-%' OR yard_inventory_id::text LIKE 'd0000000-0000-0000-0002-%');
  DELETE FROM warehouse_jobs WHERE id::text LIKE 'c0000000-0000-0000-0002-%' OR yard_inventory_id::text LIKE 'd0000000-0000-0000-0002-%';
  -- o que outras partes (ou quem usou a demonstração) ligaram a esses lotes e contêineres:
  -- as unidades dos documentos aduaneiros voltam a ser ligadas mais abaixo ($ext$); o resto é solto
  DELETE FROM customs_document_units WHERE cargo_lot_id::text LIKE 'e0000000-0000-0000-0002-%';
  DELETE FROM wagon_loads WHERE cargo_lot_id::text LIKE 'e0000000-0000-0000-0002-%' OR yard_inventory_id::text LIKE 'd0000000-0000-0000-0002-%';
  UPDATE damage_reports SET cargo_lot_id = NULL WHERE cargo_lot_id::text LIKE 'e0000000-0000-0000-0002-%';
  UPDATE edi_messages SET yard_inventory_id = NULL WHERE yard_inventory_id::text LIKE 'd0000000-0000-0000-0002-%';
  DELETE FROM cargo_lots WHERE id::text LIKE 'e0000000-0000-0000-0002-%';
  DELETE FROM yard_inventory WHERE id::text LIKE 'd0000000-0000-0000-0002-%';
  DELETE FROM cargo_holds WHERE external_ref = 'seed-armazem';

  INSERT INTO yard_inventory (id, tenant_id, facility_id, container_number, iso_type, is_full, storage_unit_id, status, arrived_at) VALUES
   ('d0000000-0000-0000-0002-000000000010', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'MSKU5512005', '45G1', true, md5('wh-W-A01')::uuid, 'awaiting_unstuff', now() - interval '2 days'),
   ('d0000000-0000-0000-0002-000000000011', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'TGHU1180239', '22G1', true, md5('wh-W-A02')::uuid, 'stuffed_awaiting_ship', now() - interval '2 days'),
   ('d0000000-0000-0000-0002-000000000012', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'MSCU7781200', '42G1', false, md5('wh-W-A03')::uuid, 'unstuffed_empty', now() - interval '2 days'),
   ('d0000000-0000-0000-0002-000000000013', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'BMOU4410983', '45G1', true, md5('wh-W-A05')::uuid, 'awaiting_unstuff', now() - interval '2 days'),
   ('d0000000-0000-0000-0002-000000000014', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'HLXU6612319', '22G1', true, md5('wh-W-A06')::uuid, 'customs_hold', now() - interval '2 days'),
   ('d0000000-0000-0000-0002-000000000015', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'CAIU7720010', '45G1', true, md5('wh-W-A08')::uuid, 'stuffed_awaiting_ship', now() - interval '2 days'),
   ('d0000000-0000-0000-0002-000000000016', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'TCNU2290877', '45G1', true, md5('wh-W-B01')::uuid, 'awaiting_unstuff', now() - interval '2 days'),
   ('d0000000-0000-0000-0002-000000000017', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'FSCU8812231', '22G1', false, md5('wh-W-B02')::uuid, 'empty_for_stuffing', now() - interval '2 days'),
   ('d0000000-0000-0000-0002-000000000018', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'TCLU3302152', '45G1', true, md5('wh-W-B05')::uuid, 'awaiting_unstuff', now() - interval '2 days'),
   ('d0000000-0000-0000-0002-000000000019', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'SEGU4401926', '45R1', true, md5('wh-W-B06')::uuid, 'customs_hold', now() - interval '2 days'),
   ('d0000000-0000-0000-0002-000000000020', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'MRKU7781090', '22G1', true, md5('wh-W-B07')::uuid, 'stuffed_awaiting_ship', now() - interval '2 days'),
   ('d0000000-0000-0000-0002-000000000021', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'CAIU5521148', '45G1', false, md5('wh-W-C02')::uuid, 'empty_for_stuffing', now() - interval '2 days'),
   ('d0000000-0000-0000-0002-000000000022', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'DFSU6620194', '45G1', false, md5('wh-W-C03')::uuid, 'empty_for_stuffing', now() - interval '2 days'),
   ('d0000000-0000-0000-0002-000000000023', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'GESU5518825', '22G1', false, md5('wh-W-C04')::uuid, 'empty_for_stuffing', now() - interval '2 days'),
   ('d0000000-0000-0000-0002-000000000024', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'TEMU9911209', '45G1', true, md5('wh-W-C07')::uuid, 'awaiting_unstuff', now() - interval '2 days');

  INSERT INTO cargo_holds (tenant_id, facility_id, container_number, hold_type, source_system, active, applied_at, external_ref) VALUES
   ('11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'HLXU6612319', 'customs', 'RFB', true, now() - interval '1 day', 'seed-armazem'),
   ('11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'SEGU4401926', 'customs', 'RFB', true, now() - interval '1 day', 'seed-armazem');

  INSERT INTO cargo_lots (id, tenant_id, facility_id, lot_number, client_company_id, customs_doc_type, customs_doc_number, description, packaging, packages_total, packages_on_hand,
                          gross_weight_kg, is_dangerous, imo_class, needs_cold, storage_unit_id, origin_container, status, hold_reason, received_at) VALUES
   ('e0000000-0000-0000-0002-000000000001', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'LOTE-1101', (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND legal_name = 'Importadora Atlântica Ltda.' LIMIT 1), 'DI', '26/1834410-2', 'Eletrodomésticos (caixas)', 'caixas', 840, 840, 18200, false, NULL, false, md5('wh-RUA-C-01')::uuid, 'MSCU7781200', 'stored', NULL, now()),
   ('e0000000-0000-0000-0002-000000000002', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'LOTE-1104', (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND legal_name = 'Metalúrgica Litoral S.A.' LIMIT 1), 'DUE', '26BR000781234', 'Lote 317 · bobinas de aço', 'volumes', 42, 0, 31500, false, NULL, false, NULL, NULL, 'expected', NULL, NULL),
   ('e0000000-0000-0000-0002-000000000003', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'LOTE-1105', (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND legal_name = 'Eletro Brasil Importadora Ltda.' LIMIT 1), 'DI', '26/1855090-4', 'Componentes eletrônicos (caixas)', 'caixas', 1120, 0, 21600, false, NULL, false, NULL, 'TCLU3302152', 'expected', NULL, NULL),
   ('e0000000-0000-0000-0002-000000000004', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'LOTE-1106', (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND legal_name = 'Agro Cerrado S.A.' LIMIT 1), 'DI', '26/1840011-7', 'Lote 298 · fertilizante ensacado', 'volumes', 64, 64, 19200, false, NULL, false, md5('wh-RUA-B-03')::uuid, NULL, 'stored', NULL, now()),
   ('e0000000-0000-0000-0002-000000000005', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'LOTE-1107', (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND legal_name = 'Café Planalto Exportadora Ltda.' LIMIT 1), 'DUE', '26BR000790115', 'Lote 305 · café em grãos', 'sacas', 300, 300, 18000, false, NULL, false, md5('wh-RUA-E-07')::uuid, NULL, 'stored', NULL, now()),
   ('e0000000-0000-0000-0002-000000000006', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'LOTE-1108', (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND legal_name = 'Têxtil Serra Ltda.' LIMIT 1), 'DTA', '26/0045120', 'Lote 301 · tecidos', 'volumes', 18, 18, 2400, false, NULL, false, md5('wh-RUA-A-12')::uuid, NULL, 'held', 'payment', now()),
   ('e0000000-0000-0000-0002-000000000007', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'LOTE-1109', (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND legal_name = 'Papel & Celulose Sul S.A.' LIMIT 1), 'DUE', '26BR000792301', 'Lote 322 · papel em bobinas', 'volumes', 120, 0, 60000, false, NULL, false, NULL, NULL, 'expected', NULL, NULL),
   ('e0000000-0000-0000-0002-000000000008', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'LOTE-1110', (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND legal_name = 'Química Baixada Ltda.' LIMIT 1), 'DI', '26/1851733-2', 'Resinas (paletes)', 'paletes', 26, 0, 9400, true, '3', false, NULL, 'HLXU6612319', 'expected', NULL, NULL),
   ('e0000000-0000-0000-0002-000000000009', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'LOTE-1111', (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND legal_name = 'Frutas do Vale Exportação Ltda.' LIMIT 1), 'DI', '26/1858112-9', 'Lote 310 · frutas frescas', 'volumes', 36, 36, 7200, false, NULL, true, md5('wh-CF-1-01')::uuid, NULL, 'stored', NULL, now());

  INSERT INTO warehouse_jobs (id, tenant_id, facility_id, job_number, job_type, scheduled_at, yard_inventory_id, dock_area_id, client_company_id, team,
                              qty_planned, qty_done, uom, status, started_at, finished_at, vehicle_plate, target_unit_id) VALUES
   ('c0000000-0000-0000-0002-000000000001', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'T-1101', 'unstuff', (today + time '07:30') AT TIME ZONE 'America/Sao_Paulo', (SELECT id FROM yard_inventory WHERE container_number = 'MSCU7781200' AND departed_at IS NULL LIMIT 1), 'a0000000-0000-0000-0002-000000000007', (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND legal_name = 'Importadora Atlântica Ltda.' LIMIT 1), 'Equipe 2 · empilhadeira E-04', 840, 840, 'vol', 'done', (today + time '07:30' + interval '5 minutes') AT TIME ZONE 'America/Sao_Paulo', (today + time '07:30' + interval '100 minutes') AT TIME ZONE 'America/Sao_Paulo', NULL, md5('wh-RUA-C-01')::uuid),
   ('c0000000-0000-0000-0002-000000000002', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'T-1104', 'receive', (today + time '09:00') AT TIME ZONE 'America/Sao_Paulo', NULL, 'a0000000-0000-0000-0002-000000000002', (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND legal_name = 'Metalúrgica Litoral S.A.' LIMIT 1), 'Equipe 1 · E-01', 42, 28, 'vol', 'in_progress', (today + time '09:00' + interval '5 minutes') AT TIME ZONE 'America/Sao_Paulo', NULL, 'SPL6C54', md5('wh-RUA-A-11')::uuid),
   ('c0000000-0000-0000-0002-000000000003', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'T-1105', 'unstuff', (today + time '10:30') AT TIME ZONE 'America/Sao_Paulo', (SELECT id FROM yard_inventory WHERE container_number = 'TCLU3302152' AND departed_at IS NULL LIMIT 1), 'a0000000-0000-0000-0002-000000000008', (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND legal_name = 'Eletro Brasil Importadora Ltda.' LIMIT 1), 'Equipe 3 · E-02, E-05', 1120, 610, 'vol', 'in_progress', (today + time '10:30' + interval '5 minutes') AT TIME ZONE 'America/Sao_Paulo', NULL, NULL, md5('wh-RUA-D-01')::uuid),
   ('c0000000-0000-0000-0002-000000000004', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'T-1106', 'deliver', (today + time '13:00') AT TIME ZONE 'America/Sao_Paulo', NULL, 'a0000000-0000-0000-0002-000000000004', (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND legal_name = 'Agro Cerrado S.A.' LIMIT 1), 'Equipe 1 · E-03', 64, 40, 'vol', 'in_progress', (today + time '13:00' + interval '5 minutes') AT TIME ZONE 'America/Sao_Paulo', NULL, 'GHN5C45', md5('wh-RUA-B-03')::uuid),
   ('c0000000-0000-0000-0002-000000000005', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'T-1107', 'stuff', (today + time '14:00') AT TIME ZONE 'America/Sao_Paulo', (SELECT id FROM yard_inventory WHERE container_number = 'CAIU5521148' AND departed_at IS NULL LIMIT 1), NULL, (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND legal_name = 'Café Planalto Exportadora Ltda.' LIMIT 1), 'Equipe 2 · E-04', 300, 0, 'vol', 'scheduled', NULL, NULL, NULL, md5('wh-RUA-E-07')::uuid),
   ('c0000000-0000-0000-0002-000000000006', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'T-1108', 'deliver', (today + time '15:00') AT TIME ZONE 'America/Sao_Paulo', NULL, NULL, (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND legal_name = 'Têxtil Serra Ltda.' LIMIT 1), NULL, 18, 0, 'vol', 'scheduled', NULL, NULL, 'HGF4H51', md5('wh-RUA-A-12')::uuid),
   ('c0000000-0000-0000-0002-000000000007', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'T-1109', 'receive', (today + time '15:30') AT TIME ZONE 'America/Sao_Paulo', NULL, 'a0000000-0000-0000-0002-000000000003', (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND legal_name = 'Papel & Celulose Sul S.A.' LIMIT 1), 'Equipe 1 · E-01', 120, 0, 'vol', 'assigned', NULL, NULL, 'NML1E24', md5('wh-RUA-F-01')::uuid),
   ('c0000000-0000-0000-0002-000000000008', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'T-1110', 'unstuff', (today + time '16:30') AT TIME ZONE 'America/Sao_Paulo', (SELECT id FROM yard_inventory WHERE container_number = 'HLXU6612319' AND departed_at IS NULL LIMIT 1), NULL, (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND legal_name = 'Química Baixada Ltda.' LIMIT 1), 'Equipe 3 · E-02', 26, 0, 'pallet', 'scheduled', NULL, NULL, NULL, md5('wh-IMO-02')::uuid),
   ('c0000000-0000-0000-0002-000000000009', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'T-1111', 'deliver', (today + time '17:00') AT TIME ZONE 'America/Sao_Paulo', NULL, NULL, (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND legal_name = 'Frutas do Vale Exportação Ltda.' LIMIT 1), 'Equipe 1 · E-03', 36, 0, 'vol', 'scheduled', NULL, NULL, 'LKJ3G42', md5('wh-CF-1-01')::uuid);

  INSERT INTO warehouse_job_lots (job_id, cargo_lot_id, qty_planned, qty_done) VALUES
   ('c0000000-0000-0000-0002-000000000001', 'e0000000-0000-0000-0002-000000000001', 840, 840),
   ('c0000000-0000-0000-0002-000000000002', 'e0000000-0000-0000-0002-000000000002', 42, 28),
   ('c0000000-0000-0000-0002-000000000003', 'e0000000-0000-0000-0002-000000000003', 1120, 610),
   ('c0000000-0000-0000-0002-000000000004', 'e0000000-0000-0000-0002-000000000004', 64, 40),
   ('c0000000-0000-0000-0002-000000000005', 'e0000000-0000-0000-0002-000000000005', 300, 0),
   ('c0000000-0000-0000-0002-000000000006', 'e0000000-0000-0000-0002-000000000006', 18, 0),
   ('c0000000-0000-0000-0002-000000000007', 'e0000000-0000-0000-0002-000000000007', 120, 0),
   ('c0000000-0000-0000-0002-000000000008', 'e0000000-0000-0000-0002-000000000008', 26, 0),
   ('c0000000-0000-0000-0002-000000000009', 'e0000000-0000-0000-0002-000000000009', 36, 0);
END $wh$;

-- novos trabalhos e lotes continuam depois dos de exemplo
UPDATE document_sequences SET next_value = GREATEST(next_value, 1200)
 WHERE facility_id = 'f1111111-0000-0000-0000-000000000001' AND doc_type IN ('warehouse_job', 'cargo_lot');


-- ---------------------------------------------------------------------
-- Pátio de veículos e granéis líquidos (migração 018), no STS01
-- ---------------------------------------------------------------------
INSERT INTO facility_areas (id, tenant_id, facility_id, code, name, area_type, status, status_reason, attrs) VALUES
 ('a0000000-0000-0000-0003-000000000001', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'RAMPAS', 'Rampas de cegonhas e pranchas', 'ramp', 'available', NULL, '{}'),
 ('a0000000-0000-0000-0003-000000000002', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'VEH-A', 'Área A – veículos leves', 'vehicle_yard', 'available', NULL, '{}'),
 ('a0000000-0000-0000-0003-000000000003', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'VEH-B', 'Área B – caminhões, ônibus e máquinas', 'heavy_yard', 'available', NULL, '{}'),
 ('a0000000-0000-0000-0003-000000000010', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'TQ-PARQUE', 'Parque de tanques', 'tank_farm', 'available', NULL, '{}')
ON CONFLICT (id) DO NOTHING;
INSERT INTO facility_areas (id, tenant_id, facility_id, code, name, area_type, status, attrs)
SELECT ('a0000000-0000-0000-0003-0000000000' || (20 + n))::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'BAIA-' || n, 'Baia ' || n, 'loading_bay', 'available', '{}'
  FROM generate_series(1, 6) n
ON CONFLICT (id) DO NOTHING;

INSERT INTO storage_units (id, tenant_id, facility_id, area_id, code, unit_type, capacity, uom, reserved_for, status) VALUES
 (md5('veh-lane-L01')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0003-000000000002', 'L01', 'vehicle_lane', 40, 'un', '{"flow": "export", "label": "MAERSK SANTANA 612S → Zeebrugge", "pod": "BEZEE"}'::jsonb, 'active'),
 (md5('veh-lane-L02')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0003-000000000002', 'L02', 'vehicle_lane', 40, 'un', '{"flow": "export", "label": "MAERSK SANTANA 612S → Zeebrugge", "pod": "BEZEE"}'::jsonb, 'active'),
 (md5('veh-lane-L03')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0003-000000000002', 'L03', 'vehicle_lane', 40, 'un', '{"flow": "export", "label": "MAERSK SANTANA 612S → Southampton", "pod": "GBSOU"}'::jsonb, 'active'),
 (md5('veh-lane-L04')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0003-000000000002', 'L04', 'vehicle_lane', 40, 'un', '{"flow": "export", "label": "MAERSK SANTANA 612S → Zeebrugge", "pod": "BEZEE"}'::jsonb, 'active'),
 (md5('veh-lane-L05')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0003-000000000002', 'L05', 'vehicle_lane', 40, 'un', '{"flow": "export", "label": "MAERSK SANTANA 612S → Southampton", "pod": "GBSOU"}'::jsonb, 'active'),
 (md5('veh-lane-L06')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0003-000000000002', 'L06', 'vehicle_lane', 40, 'un', '{"flow": "free", "label": null}'::jsonb, 'active'),
 (md5('veh-lane-L07')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0003-000000000002', 'L07', 'vehicle_lane', 40, 'un', '{"flow": "free", "label": null}'::jsonb, 'active'),
 (md5('veh-lane-L08')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0003-000000000002', 'L08', 'vehicle_lane', 40, 'un', '{"flow": "export", "label": "GRANDE AMBURGO 027E → Houston", "pod": "USHOU"}'::jsonb, 'active'),
 (md5('veh-lane-L09')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0003-000000000002', 'L09', 'vehicle_lane', 40, 'un', '{"flow": "import", "label": "Desembarque MSC AURORA 451N"}'::jsonb, 'active'),
 (md5('veh-lane-L10')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0003-000000000002', 'L10', 'vehicle_lane', 40, 'un', '{"flow": "import", "label": "Desembarque MSC AURORA 451N"}'::jsonb, 'active'),
 (md5('veh-lane-L11')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0003-000000000002', 'L11', 'vehicle_lane', 40, 'un', '{"flow": "import", "label": "Desembarque MSC AURORA 451N"}'::jsonb, 'active'),
 (md5('veh-lane-L12')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0003-000000000002', 'L12', 'vehicle_lane', 40, 'un', '{"flow": "damage", "label": "Retenção para vistoria"}'::jsonb, 'active')
ON CONFLICT (facility_id, code) DO NOTHING;
INSERT INTO storage_units (id, tenant_id, facility_id, area_id, code, unit_type, capacity, uom, max_length_m, max_weight_t, status) VALUES
 (md5('veh-spot-H1-1')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0003-000000000003', 'H1-1', 'heavy_spot', 1, 'un', 14, 30, 'active'),
 (md5('veh-spot-H1-2')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0003-000000000003', 'H1-2', 'heavy_spot', 1, 'un', 14, 30, 'active'),
 (md5('veh-spot-H1-3')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0003-000000000003', 'H1-3', 'heavy_spot', 1, 'un', 14, 30, 'active'),
 (md5('veh-spot-H1-4')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0003-000000000003', 'H1-4', 'heavy_spot', 1, 'un', 14, 30, 'active'),
 (md5('veh-spot-H1-5')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0003-000000000003', 'H1-5', 'heavy_spot', 1, 'un', 14, 30, 'active'),
 (md5('veh-spot-H2-1')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0003-000000000003', 'H2-1', 'heavy_spot', 1, 'un', 14, 30, 'active'),
 (md5('veh-spot-H2-2')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0003-000000000003', 'H2-2', 'heavy_spot', 1, 'un', 14, 30, 'active'),
 (md5('veh-spot-H2-3')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0003-000000000003', 'H2-3', 'heavy_spot', 1, 'un', 14, 30, 'active'),
 (md5('veh-spot-H2-4')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0003-000000000003', 'H2-4', 'heavy_spot', 1, 'un', 14, 30, 'active'),
 (md5('veh-spot-H2-5')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0003-000000000003', 'H2-5', 'heavy_spot', 1, 'un', 14, 30, 'active'),
 (md5('veh-spot-H3-1')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0003-000000000003', 'H3-1', 'heavy_spot', 1, 'un', 15, 20, 'active'),
 (md5('veh-spot-H3-2')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0003-000000000003', 'H3-2', 'heavy_spot', 1, 'un', 15, 20, 'active'),
 (md5('veh-spot-H3-3')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0003-000000000003', 'H3-3', 'heavy_spot', 1, 'un', 15, 20, 'active'),
 (md5('veh-spot-H3-4')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0003-000000000003', 'H3-4', 'heavy_spot', 1, 'un', 15, 20, 'active'),
 (md5('veh-spot-H3-5')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0003-000000000003', 'H3-5', 'heavy_spot', 1, 'un', 15, 20, 'active'),
 (md5('veh-spot-H4-1')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0003-000000000003', 'H4-1', 'heavy_spot', 1, 'un', 10, 15, 'active'),
 (md5('veh-spot-H4-2')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0003-000000000003', 'H4-2', 'heavy_spot', 1, 'un', 10, 15, 'active'),
 (md5('veh-spot-H4-3')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0003-000000000003', 'H4-3', 'heavy_spot', 1, 'un', 10, 15, 'active'),
 (md5('veh-spot-H4-4')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0003-000000000003', 'H4-4', 'heavy_spot', 1, 'un', 10, 15, 'active'),
 (md5('veh-spot-H4-5')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0003-000000000003', 'H4-5', 'heavy_spot', 1, 'un', 10, 15, 'active')
ON CONFLICT (facility_id, code) DO NOTHING;
INSERT INTO equipment (id, tenant_id, facility_id, area_id, code, equipment_type, mode, status, status_reason) VALUES
 (md5('veh-ramp-R1')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0003-000000000001', 'R1', 'vehicle_ramp', 'both', 'available', NULL),
 (md5('veh-ramp-R2')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0003-000000000001', 'R2', 'vehicle_ramp', 'both', 'available', NULL),
 (md5('veh-ramp-R3')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0003-000000000001', 'R3', 'vehicle_ramp', 'both', 'available', NULL),
 (md5('veh-ramp-R4')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0003-000000000001', 'R4', 'vehicle_ramp', 'both', 'available', NULL),
 (md5('veh-ramp-R5')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0003-000000000001', 'R5', 'vehicle_ramp', 'both', 'available', NULL),
 (md5('veh-ramp-R6')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0003-000000000001', 'R6', 'vehicle_ramp', 'both', 'maintenance', 'Rampa hidráulica em manutenção'),
 (md5('veh-ramp-P1')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0003-000000000001', 'P1', 'lowboy_ramp', 'both', 'available', NULL),
 (md5('veh-ramp-P2')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0003-000000000001', 'P2', 'lowboy_ramp', 'both', 'available', NULL)
ON CONFLICT (facility_id, code) DO NOTHING;
INSERT INTO storage_units (id, tenant_id, facility_id, area_id, code, unit_type, capacity, uom, product_id, high_level_pct, low_level_pct, status, status_reason) VALUES
 (md5('liq-tank-TQ-01')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0003-000000000010', 'TQ-01', 'tank', 5000, 'm3', (SELECT id FROM products WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'DIESEL_S10'), 90, 10, 'active', NULL),
 (md5('liq-tank-TQ-02')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0003-000000000010', 'TQ-02', 'tank', 5000, 'm3', (SELECT id FROM products WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'DIESEL_S10'), 90, 10, 'active', NULL),
 (md5('liq-tank-TQ-03')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0003-000000000010', 'TQ-03', 'tank', 4000, 'm3', (SELECT id FROM products WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'GASOLINA_A'), 90, 10, 'active', NULL),
 (md5('liq-tank-TQ-04')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0003-000000000010', 'TQ-04', 'tank', 4000, 'm3', (SELECT id FROM products WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'ETANOL_HID'), 90, 10, 'active', NULL),
 (md5('liq-tank-TQ-05')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0003-000000000010', 'TQ-05', 'tank', 2000, 'm3', (SELECT id FROM products WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'ETANOL_ANI'), 90, 10, 'active', NULL),
 (md5('liq-tank-TQ-06')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0003-000000000010', 'TQ-06', 'tank', 3000, 'm3', (SELECT id FROM products WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'DIESEL_S500'), 90, 10, 'active', NULL),
 (md5('liq-tank-TQ-07')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0003-000000000010', 'TQ-07', 'tank', 1500, 'm3', (SELECT id FROM products WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'BIODIESEL'), 90, 10, 'active', NULL),
 (md5('liq-tank-TQ-08')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0003-000000000010', 'TQ-08', 'tank', 3000, 'm3', NULL, 90, 10, 'cleaning', 'Limpeza programada')
ON CONFLICT (facility_id, code) DO NOTHING;
INSERT INTO equipment (id, tenant_id, facility_id, area_id, code, equipment_type, mode, product_id, source_unit_id, target_unit_id, nominal_rate, rate_uom, status, status_reason) VALUES
 (md5('liq-skid-SK-01')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0003-000000000021', 'SK-01', 'meter_skid', 'load', (SELECT id FROM products WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'DIESEL_S10'), md5('liq-tank-TQ-01')::uuid, NULL, 2200, 'L/min', 'available', NULL),
 (md5('liq-skid-SK-02')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0003-000000000022', 'SK-02', 'meter_skid', 'load', (SELECT id FROM products WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'GASOLINA_A'), md5('liq-tank-TQ-03')::uuid, NULL, 2200, 'L/min', 'available', NULL),
 (md5('liq-skid-SK-03')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0003-000000000023', 'SK-03', 'meter_skid', 'load', (SELECT id FROM products WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'ETANOL_HID'), md5('liq-tank-TQ-04')::uuid, NULL, 2200, 'L/min', 'blocked', 'Sensor de aterramento em falha'),
 (md5('liq-skid-SK-04')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0003-000000000024', 'SK-04', 'meter_skid', 'load', (SELECT id FROM products WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'DIESEL_S500'), md5('liq-tank-TQ-06')::uuid, NULL, 2200, 'L/min', 'available', NULL),
 (md5('liq-skid-SK-05')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0003-000000000025', 'SK-05', 'meter_skid', 'unload', (SELECT id FROM products WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'ETANOL_ANI'), NULL, md5('liq-tank-TQ-05')::uuid, 2200, 'L/min', 'available', NULL),
 (md5('liq-skid-SK-06')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0003-000000000026', 'SK-06', 'meter_skid', 'unload', (SELECT id FROM products WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'BIODIESEL'), NULL, md5('liq-tank-TQ-07')::uuid, 2200, 'L/min', 'available', NULL)
ON CONFLICT (facility_id, code) DO NOTHING;
INSERT INTO trailers (id, tenant_id, company_id, plate, trailer_type, status)
SELECT 'ab000000-0000-0000-0003-000000000001', '11111111-1111-1111-1111-111111111111', (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'Rodolog Sul'), 'TQN7R89', 'tank', 'active'
ON CONFLICT DO NOTHING;

-- operações de exemplo de hoje (cegonhas e caminhões-tanque): num dia novo são recriadas do zero
DO $vl$
DECLARE today date := (now() AT TIME ZONE 'America/Sao_Paulo')::date;
BEGIN
  IF EXISTS (SELECT 1 FROM truck_operations WHERE id = 'b1000000-0000-0000-0003-000000000001'
              AND (scheduled_at AT TIME ZONE 'America/Sao_Paulo')::date = today) THEN
    RETURN;
  END IF;
  DELETE FROM carrier_load_items WHERE truck_operation_id::text LIKE 'b1000000-%' OR cargo_vehicle_id IN (SELECT id FROM cargo_vehicles WHERE vin LIKE '9BWDK%');
  DELETE FROM damage_reports WHERE cargo_vehicle_id IN (SELECT id FROM cargo_vehicles WHERE vin LIKE '9BWDK%');
  DELETE FROM truck_operations WHERE id::text LIKE 'b1000000-%';
  DELETE FROM cargo_vehicles WHERE vin LIKE '9BWDK%';
  DELETE FROM stock_movements WHERE notes LIKE 'seed-liq%';
  DELETE FROM vehicle_certificates WHERE trailer_id = 'ab000000-0000-0000-0003-000000000001';
  INSERT INTO vehicle_certificates (tenant_id, trailer_id, cert_type, number, valid_until) VALUES ('11111111-1111-1111-1111-111111111111', 'ab000000-0000-0000-0003-000000000001', 'CIPP', 'CIPP-2025-88120', today - 10);
  INSERT INTO cargo_vehicles (id, tenant_id, facility_id, vin, model, category, flow, vessel_visit_id, pod_unlocode, customs_released, storage_unit_id, status, arrived_at)
  SELECT md5('veh-L01-' || k)::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', '9BWDK' || upper(substr(md5('veh-L01-' || k), 1, 12)), (ARRAY['Hatch 1.0 · branco','Sedan 1.6 · prata','SUV compacto · preto','Picape média · cinza','Hatch 1.0 · vermelho','SUV médio · azul'])[1 + k % 6], 'light', 'export', '7e000000-0000-0000-0000-000000000002', 'BEZEE', true, md5('veh-lane-L01')::uuid, 'in_yard', now() - ((k + 20) || ' hours')::interval
    FROM generate_series(1, 40) k;
  INSERT INTO cargo_vehicles (id, tenant_id, facility_id, vin, model, category, flow, vessel_visit_id, pod_unlocode, customs_released, storage_unit_id, status, arrived_at)
  SELECT md5('veh-L02-' || k)::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', '9BWDK' || upper(substr(md5('veh-L02-' || k), 1, 12)), (ARRAY['Hatch 1.0 · branco','Sedan 1.6 · prata','SUV compacto · preto','Picape média · cinza','Hatch 1.0 · vermelho','SUV médio · azul'])[1 + k % 6], 'light', 'export', '7e000000-0000-0000-0000-000000000002', 'BEZEE', true, md5('veh-lane-L02')::uuid, 'in_yard', now() - ((k + 20) || ' hours')::interval
    FROM generate_series(1, 36) k;
  INSERT INTO cargo_vehicles (id, tenant_id, facility_id, vin, model, category, flow, vessel_visit_id, pod_unlocode, customs_released, storage_unit_id, status, arrived_at)
  SELECT md5('veh-L03-' || k)::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', '9BWDK' || upper(substr(md5('veh-L03-' || k), 1, 12)), (ARRAY['Hatch 1.0 · branco','Sedan 1.6 · prata','SUV compacto · preto','Picape média · cinza','Hatch 1.0 · vermelho','SUV médio · azul'])[1 + k % 6], 'light', 'export', '7e000000-0000-0000-0000-000000000002', 'GBSOU', true, md5('veh-lane-L03')::uuid, 'in_yard', now() - ((k + 20) || ' hours')::interval
    FROM generate_series(1, 22) k;
  INSERT INTO cargo_vehicles (id, tenant_id, facility_id, vin, model, category, flow, vessel_visit_id, pod_unlocode, customs_released, storage_unit_id, status, arrived_at)
  SELECT md5('veh-L04-' || k)::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', '9BWDK' || upper(substr(md5('veh-L04-' || k), 1, 12)), (ARRAY['Hatch 1.0 · branco','Sedan 1.6 · prata','SUV compacto · preto','Picape média · cinza','Hatch 1.0 · vermelho','SUV médio · azul'])[1 + k % 6], 'light', 'export', '7e000000-0000-0000-0000-000000000002', 'BEZEE', true, md5('veh-lane-L04')::uuid, 'in_yard', now() - ((k + 20) || ' hours')::interval
    FROM generate_series(1, 17) k;
  INSERT INTO cargo_vehicles (id, tenant_id, facility_id, vin, model, category, flow, vessel_visit_id, pod_unlocode, customs_released, storage_unit_id, status, arrived_at)
  SELECT md5('veh-L05-' || k)::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', '9BWDK' || upper(substr(md5('veh-L05-' || k), 1, 12)), (ARRAY['Hatch 1.0 · branco','Sedan 1.6 · prata','SUV compacto · preto','Picape média · cinza','Hatch 1.0 · vermelho','SUV médio · azul'])[1 + k % 6], 'light', 'export', '7e000000-0000-0000-0000-000000000002', 'GBSOU', true, md5('veh-lane-L05')::uuid, 'in_yard', now() - ((k + 20) || ' hours')::interval
    FROM generate_series(1, 12) k;
  INSERT INTO cargo_vehicles (id, tenant_id, facility_id, vin, model, category, flow, vessel_visit_id, pod_unlocode, customs_released, storage_unit_id, status, arrived_at)
  SELECT md5('veh-L08-' || k)::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', '9BWDK' || upper(substr(md5('veh-L08-' || k), 1, 12)), (ARRAY['Hatch 1.0 · branco','Sedan 1.6 · prata','SUV compacto · preto','Picape média · cinza','Hatch 1.0 · vermelho','SUV médio · azul'])[1 + k % 6], 'light', 'export', '7e000000-0000-0000-0000-000000000003', 'USHOU', true, md5('veh-lane-L08')::uuid, 'in_yard', now() - ((k + 20) || ' hours')::interval
    FROM generate_series(1, 18) k;
  INSERT INTO cargo_vehicles (id, tenant_id, facility_id, vin, model, category, flow, vessel_visit_id, pod_unlocode, customs_released, storage_unit_id, status, arrived_at)
  SELECT md5('veh-L09-' || k)::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', '9BWDK' || upper(substr(md5('veh-L09-' || k), 1, 12)), (ARRAY['Hatch 1.0 · branco','Sedan 1.6 · prata','SUV compacto · preto','Picape média · cinza','Hatch 1.0 · vermelho','SUV médio · azul'])[1 + k % 6], 'light', 'import', '7e000000-0000-0000-0000-000000000001', NULL, true, md5('veh-lane-L09')::uuid, 'in_yard', now() - ((k + 20) || ' hours')::interval
    FROM generate_series(1, 21) k;
  INSERT INTO cargo_vehicles (id, tenant_id, facility_id, vin, model, category, flow, vessel_visit_id, pod_unlocode, customs_released, storage_unit_id, status, arrived_at)
  SELECT md5('veh-L10-' || k)::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', '9BWDK' || upper(substr(md5('veh-L10-' || k), 1, 12)), (ARRAY['Hatch 1.0 · branco','Sedan 1.6 · prata','SUV compacto · preto','Picape média · cinza','Hatch 1.0 · vermelho','SUV médio · azul'])[1 + k % 6], 'light', 'import', '7e000000-0000-0000-0000-000000000001', NULL, true, md5('veh-lane-L10')::uuid, 'in_yard', now() - ((k + 20) || ' hours')::interval
    FROM generate_series(1, 23) k;
  INSERT INTO cargo_vehicles (id, tenant_id, facility_id, vin, model, category, flow, vessel_visit_id, pod_unlocode, customs_released, storage_unit_id, status, arrived_at)
  SELECT md5('veh-L11-' || k)::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', '9BWDK' || upper(substr(md5('veh-L11-' || k), 1, 12)), (ARRAY['Hatch 1.0 · branco','Sedan 1.6 · prata','SUV compacto · preto','Picape média · cinza','Hatch 1.0 · vermelho','SUV médio · azul'])[1 + k % 6], 'light', 'import', '7e000000-0000-0000-0000-000000000001', NULL, true, md5('veh-lane-L11')::uuid, 'in_yard', now() - ((k + 20) || ' hours')::interval
    FROM generate_series(1, 40) k;
  INSERT INTO cargo_vehicles (id, tenant_id, facility_id, vin, model, category, flow, vessel_visit_id, pod_unlocode, customs_released, storage_unit_id, status, arrived_at)
  SELECT md5('veh-L12-' || k)::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', '9BWDK' || upper(substr(md5('veh-L12-' || k), 1, 12)), (ARRAY['Hatch 1.0 · branco','Sedan 1.6 · prata','SUV compacto · preto','Picape média · cinza','Hatch 1.0 · vermelho','SUV médio · azul'])[1 + k % 6], 'light', 'export', NULL, NULL, true, md5('veh-lane-L12')::uuid, 'held', now() - ((k + 20) || ' hours')::interval
    FROM generate_series(1, 7) k;
  INSERT INTO cargo_vehicles (id, tenant_id, facility_id, vin, model, category, length_m, weight_t, flow, vessel_visit_id, pod_unlocode, customs_released, storage_unit_id, status, arrived_at) VALUES
   (md5('veh-h-H1-1')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', '9BWDK' || upper(substr(md5('veh-h-H1-1'), 1, 12)), 'Colheitadeira', 'harvester', 11.2, 16.8, 'export', '7e000000-0000-0000-0000-000000000003', 'USHOU', true, md5('veh-spot-H1-1')::uuid, 'in_yard', now() - interval '2 days'),
   (md5('veh-h-H1-2')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', '9BWDK' || upper(substr(md5('veh-h-H1-2'), 1, 12)), 'Trator 220 cv', 'tractor', 6.1, 9.4, 'export', '7e000000-0000-0000-0000-000000000003', 'USHOU', true, md5('veh-spot-H1-2')::uuid, 'in_yard', now() - interval '2 days'),
   (md5('veh-h-H1-3')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', '9BWDK' || upper(substr(md5('veh-h-H1-3'), 1, 12)), 'Pulverizador', 'sprayer', 8.9, 12.0, 'export', '7e000000-0000-0000-0000-000000000003', 'USHOU', true, md5('veh-spot-H1-3')::uuid, 'in_yard', now() - interval '2 days'),
   (md5('veh-h-H1-5')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', '9BWDK' || upper(substr(md5('veh-h-H1-5'), 1, 12)), 'Escavadeira', 'construction', 9.8, 21.5, 'export', '7e000000-0000-0000-0000-000000000002', 'BEANR', true, md5('veh-spot-H1-5')::uuid, 'in_yard', now() - interval '2 days'),
   (md5('veh-h-H2-1')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', '9BWDK' || upper(substr(md5('veh-h-H2-1'), 1, 12)), 'Caminhão 6x4', 'truck', 7.4, 9.1, 'export', '7e000000-0000-0000-0000-000000000002', 'BEANR', true, md5('veh-spot-H2-1')::uuid, 'in_yard', now() - interval '2 days'),
   (md5('veh-h-H2-2')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', '9BWDK' || upper(substr(md5('veh-h-H2-2'), 1, 12)), 'Caminhão 6x4', 'truck', 7.4, 9.1, 'export', '7e000000-0000-0000-0000-000000000002', 'BEANR', true, md5('veh-spot-H2-2')::uuid, 'in_yard', now() - interval '2 days'),
   (md5('veh-h-H2-4')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', '9BWDK' || upper(substr(md5('veh-h-H2-4'), 1, 12)), 'Cavalo mecânico', 'truck', 6.2, 8.0, 'import', '7e000000-0000-0000-0000-000000000001', NULL, true, md5('veh-spot-H2-4')::uuid, 'in_yard', now() - interval '2 days'),
   (md5('veh-h-H3-1')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', '9BWDK' || upper(substr(md5('veh-h-H3-1'), 1, 12)), 'Ônibus rodoviário', 'bus', 14.0, 14.2, 'export', '7e000000-0000-0000-0000-000000000003', 'COCTG', true, md5('veh-spot-H3-1')::uuid, 'in_yard', now() - interval '2 days'),
   (md5('veh-h-H3-2')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', '9BWDK' || upper(substr(md5('veh-h-H3-2'), 1, 12)), 'Ônibus rodoviário', 'bus', 14.0, 14.2, 'export', '7e000000-0000-0000-0000-000000000003', 'COCTG', true, md5('veh-spot-H3-2')::uuid, 'in_yard', now() - interval '2 days'),
   (md5('veh-h-H3-3')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', '9BWDK' || upper(substr(md5('veh-h-H3-3'), 1, 12)), 'Micro-ônibus', 'bus', 9.0, 6.8, 'export', '7e000000-0000-0000-0000-000000000003', 'COCTG', true, md5('veh-spot-H3-3')::uuid, 'in_yard', now() - interval '2 days'),
   (md5('veh-h-H4-2')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', '9BWDK' || upper(substr(md5('veh-h-H4-2'), 1, 12)), 'Trator 120 cv', 'tractor', 4.8, 5.2, 'export', NULL, NULL, true, md5('veh-spot-H4-2')::uuid, 'held', now() - interval '2 days');
  INSERT INTO truck_operations (id, tenant_id, facility_id, op_number, kind, direction, status, scheduled_at, vehicle_plate, carrier_company_id, driver_name, vessel_visit_id, lane_unit_id, equipment_id, planned_qty, done_qty, damaged_qty, arrived_at, called_at, started_at, finished_at, left_at) VALUES
   ('b1000000-0000-0000-0003-000000000001', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'CG-0101', 'vehicle', 'unload', 'running', (today + time '14:30') AT TIME ZONE 'America/Sao_Paulo', 'RTA4F12', (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'Rodolog Sul'), 'Marcos Oliveira', '7e000000-0000-0000-0000-000000000002', md5('veh-lane-L04')::uuid, md5('veh-ramp-R2')::uuid, 11, 7, 0, (today + time '14:40') AT TIME ZONE 'America/Sao_Paulo', (today + time '14:52') AT TIME ZONE 'America/Sao_Paulo', (today + time '14:52') AT TIME ZONE 'America/Sao_Paulo', NULL, NULL),
   ('b1000000-0000-0000-0003-000000000002', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'CG-0102', 'vehicle', 'load', 'running', (today + time '14:45') AT TIME ZONE 'America/Sao_Paulo', 'VBN7K33', (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'TransCais'), 'Ana Souza', '7e000000-0000-0000-0000-000000000001', md5('veh-lane-L09')::uuid, md5('veh-ramp-R4')::uuid, 9, 3, 0, (today + time '14:58') AT TIME ZONE 'America/Sao_Paulo', (today + time '15:05') AT TIME ZONE 'America/Sao_Paulo', (today + time '15:05') AT TIME ZONE 'America/Sao_Paulo', NULL, NULL),
   ('b1000000-0000-0000-0003-000000000003', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'CG-0103', 'vehicle', 'unload', 'waiting', (today + time '15:15') AT TIME ZONE 'America/Sao_Paulo', 'KLM2P90', (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'Litoral Express'), 'Paulo Lima', '7e000000-0000-0000-0000-000000000002', md5('veh-lane-L05')::uuid, NULL, 11, 0, 0, (today + time '15:18') AT TIME ZONE 'America/Sao_Paulo', NULL, NULL, NULL, NULL),
   ('b1000000-0000-0000-0003-000000000004', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'CG-0104', 'vehicle', 'load', 'waiting', (today + time '15:15') AT TIME ZONE 'America/Sao_Paulo', 'HJT5R41', (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'Rodolog Sul'), 'Luís Fernandes', '7e000000-0000-0000-0000-000000000001', md5('veh-lane-L10')::uuid, NULL, 10, 0, 0, (today + time '15:21') AT TIME ZONE 'America/Sao_Paulo', NULL, NULL, NULL, NULL),
   ('b1000000-0000-0000-0003-000000000005', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'CG-0105', 'vehicle', 'unload', 'done', (today + time '13:30') AT TIME ZONE 'America/Sao_Paulo', 'QWX8T07', (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'Via Porto Cargas'), 'Carlos Mendes', '7e000000-0000-0000-0000-000000000002', md5('veh-lane-L04')::uuid, md5('veh-ramp-R1')::uuid, 8, 8, 1, (today + time '13:35') AT TIME ZONE 'America/Sao_Paulo', (today + time '13:50') AT TIME ZONE 'America/Sao_Paulo', (today + time '13:50') AT TIME ZONE 'America/Sao_Paulo', (today + time '15:10') AT TIME ZONE 'America/Sao_Paulo', (today + time '15:10') AT TIME ZONE 'America/Sao_Paulo'),
   ('b1000000-0000-0000-0003-000000000006', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'CG-0106', 'vehicle', 'unload', 'scheduled', (today + time '16:00') AT TIME ZONE 'America/Sao_Paulo', 'PLM3Z66', (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'TransCais'), 'João P. Santos', '7e000000-0000-0000-0000-000000000003', md5('veh-lane-L08')::uuid, NULL, 11, 0, 0, NULL, NULL, NULL, NULL, NULL),
   ('b1000000-0000-0000-0003-000000000007', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'CG-0107', 'vehicle', 'unload', 'running', (today + time '14:00') AT TIME ZONE 'America/Sao_Paulo', 'LKR9B20', (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'Transportadora Alfa'), 'Rui Teixeira', '7e000000-0000-0000-0000-000000000003', NULL, md5('veh-ramp-P1')::uuid, 2, 1, 0, (today + time '14:05') AT TIME ZONE 'America/Sao_Paulo', (today + time '14:20') AT TIME ZONE 'America/Sao_Paulo', (today + time '14:20') AT TIME ZONE 'America/Sao_Paulo', NULL, NULL);
  INSERT INTO cargo_vehicles (id, tenant_id, facility_id, vin, model, category, length_m, weight_t, flow, vessel_visit_id, customs_released, storage_unit_id, status, arrived_at)
  SELECT md5('veh-op01-' || k)::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', '9BWDK' || upper(substr(md5('veh-op01-' || k), 1, 12)), (ARRAY['Hatch 1.0 · branco','Sedan 1.6 · prata','SUV compacto · preto','Picape média · cinza','Hatch 1.0 · vermelho','SUV médio · azul'])[1 + k % 6], 'light', NULL, NULL, 'export', '7e000000-0000-0000-0000-000000000002', true, CASE WHEN k <= 0 THEN md5('veh-lane-L12')::uuid WHEN k <= 7 THEN md5('veh-lane-L04')::uuid END, CASE WHEN k <= 0 THEN 'held' WHEN k <= 7 THEN 'in_yard' ELSE 'expected' END, CASE WHEN k <= 7 THEN now() - ((60 - k) || ' minutes')::interval END
    FROM generate_series(1, 11) k;
  INSERT INTO carrier_load_items (tenant_id, truck_operation_id, cargo_vehicle_id, direction, status, seq, scanned_at, ramp_equipment_id)
  SELECT '11111111-1111-1111-1111-111111111111', 'b1000000-0000-0000-0003-000000000001', md5('veh-op01-' || k)::uuid, 'unload', CASE WHEN k <= 0 THEN 'damaged' WHEN k <= 7 THEN 'done' ELSE 'pending' END, k,
         CASE WHEN k <= 7 THEN now() - ((60 - k) || ' minutes')::interval END, md5('veh-ramp-R2')::uuid
    FROM generate_series(1, 11) k;
  INSERT INTO cargo_vehicles (id, tenant_id, facility_id, vin, model, category, flow, vessel_visit_id, customs_released, customs_doc_number, storage_unit_id, status, arrived_at, departed_at)
  SELECT md5('veh-op02-' || k)::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', '9BWDK' || upper(substr(md5('veh-op02-' || k), 1, 12)), (ARRAY['Hatch 1.0 · branco','Sedan 1.6 · prata','SUV compacto · preto','Picape média · cinza','Hatch 1.0 · vermelho','SUV médio · azul'])[1 + k % 6], 'light', 'import', '7e000000-0000-0000-0000-000000000001', true, '26/18' || lpad((5000 + k)::text, 5, '0') || '-1',
         CASE WHEN k <= 3 THEN NULL ELSE md5('veh-lane-L09')::uuid END, CASE WHEN k <= 3 THEN 'on_carrier' ELSE 'in_yard' END, now() - interval '3 days', CASE WHEN k <= 3 THEN now() - ((40 - k) || ' minutes')::interval END
    FROM generate_series(1, 9) k;
  INSERT INTO carrier_load_items (tenant_id, truck_operation_id, cargo_vehicle_id, direction, status, seq, scanned_at, ramp_equipment_id)
  SELECT '11111111-1111-1111-1111-111111111111', 'b1000000-0000-0000-0003-000000000002', md5('veh-op02-' || k)::uuid, 'load', CASE WHEN k <= 3 THEN 'done' ELSE 'pending' END, k,
         CASE WHEN k <= 3 THEN now() - ((40 - k) || ' minutes')::interval END, md5('veh-ramp-R4')::uuid
    FROM generate_series(1, 9) k;
  INSERT INTO cargo_vehicles (id, tenant_id, facility_id, vin, model, category, length_m, weight_t, flow, vessel_visit_id, customs_released, storage_unit_id, status, arrived_at)
  SELECT md5('veh-op03-' || k)::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', '9BWDK' || upper(substr(md5('veh-op03-' || k), 1, 12)), (ARRAY['Hatch 1.0 · branco','Sedan 1.6 · prata','SUV compacto · preto','Picape média · cinza','Hatch 1.0 · vermelho','SUV médio · azul'])[1 + k % 6], 'light', NULL, NULL, 'export', '7e000000-0000-0000-0000-000000000002', true, CASE WHEN k <= 0 THEN md5('veh-lane-L12')::uuid WHEN k <= 0 THEN md5('veh-lane-L05')::uuid END, CASE WHEN k <= 0 THEN 'held' WHEN k <= 0 THEN 'in_yard' ELSE 'expected' END, CASE WHEN k <= 0 THEN now() - ((60 - k) || ' minutes')::interval END
    FROM generate_series(1, 11) k;
  INSERT INTO carrier_load_items (tenant_id, truck_operation_id, cargo_vehicle_id, direction, status, seq, scanned_at, ramp_equipment_id)
  SELECT '11111111-1111-1111-1111-111111111111', 'b1000000-0000-0000-0003-000000000003', md5('veh-op03-' || k)::uuid, 'unload', CASE WHEN k <= 0 THEN 'damaged' WHEN k <= 0 THEN 'done' ELSE 'pending' END, k,
         CASE WHEN k <= 0 THEN now() - ((60 - k) || ' minutes')::interval END, NULL
    FROM generate_series(1, 11) k;
  INSERT INTO cargo_vehicles (id, tenant_id, facility_id, vin, model, category, flow, vessel_visit_id, customs_released, customs_doc_number, storage_unit_id, status, arrived_at, departed_at)
  SELECT md5('veh-op04-' || k)::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', '9BWDK' || upper(substr(md5('veh-op04-' || k), 1, 12)), (ARRAY['Hatch 1.0 · branco','Sedan 1.6 · prata','SUV compacto · preto','Picape média · cinza','Hatch 1.0 · vermelho','SUV médio · azul'])[1 + k % 6], 'light', 'import', '7e000000-0000-0000-0000-000000000001', k > 2, '26/18' || lpad((5000 + k)::text, 5, '0') || '-1',
         CASE WHEN k <= 0 THEN NULL ELSE md5('veh-lane-L10')::uuid END, CASE WHEN k <= 0 THEN 'on_carrier' ELSE 'in_yard' END, now() - interval '3 days', CASE WHEN k <= 0 THEN now() - ((40 - k) || ' minutes')::interval END
    FROM generate_series(1, 10) k;
  INSERT INTO carrier_load_items (tenant_id, truck_operation_id, cargo_vehicle_id, direction, status, seq, scanned_at, ramp_equipment_id)
  SELECT '11111111-1111-1111-1111-111111111111', 'b1000000-0000-0000-0003-000000000004', md5('veh-op04-' || k)::uuid, 'load', CASE WHEN k <= 0 THEN 'done' ELSE 'pending' END, k,
         CASE WHEN k <= 0 THEN now() - ((40 - k) || ' minutes')::interval END, NULL
    FROM generate_series(1, 10) k;
  INSERT INTO cargo_vehicles (id, tenant_id, facility_id, vin, model, category, length_m, weight_t, flow, vessel_visit_id, customs_released, storage_unit_id, status, arrived_at)
  SELECT md5('veh-op05-' || k)::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', '9BWDK' || upper(substr(md5('veh-op05-' || k), 1, 12)), (ARRAY['Hatch 1.0 · branco','Sedan 1.6 · prata','SUV compacto · preto','Picape média · cinza','Hatch 1.0 · vermelho','SUV médio · azul'])[1 + k % 6], 'light', NULL, NULL, 'export', '7e000000-0000-0000-0000-000000000002', true, CASE WHEN k <= 1 THEN md5('veh-lane-L12')::uuid WHEN k <= 8 THEN md5('veh-lane-L04')::uuid END, CASE WHEN k <= 1 THEN 'held' WHEN k <= 8 THEN 'in_yard' ELSE 'expected' END, CASE WHEN k <= 8 THEN now() - ((60 - k) || ' minutes')::interval END
    FROM generate_series(1, 8) k;
  INSERT INTO carrier_load_items (tenant_id, truck_operation_id, cargo_vehicle_id, direction, status, seq, scanned_at, ramp_equipment_id)
  SELECT '11111111-1111-1111-1111-111111111111', 'b1000000-0000-0000-0003-000000000005', md5('veh-op05-' || k)::uuid, 'unload', CASE WHEN k <= 1 THEN 'damaged' WHEN k <= 8 THEN 'done' ELSE 'pending' END, k,
         CASE WHEN k <= 8 THEN now() - ((60 - k) || ' minutes')::interval END, md5('veh-ramp-R1')::uuid
    FROM generate_series(1, 8) k;
  INSERT INTO damage_reports (tenant_id, entity_type, cargo_vehicle_id, location_on_unit, damage_type, severity, notes, reported_at)
  VALUES ('11111111-1111-1111-1111-111111111111', 'vehicle', md5('veh-op05-1')::uuid, 'para-choque dianteiro', 'risco', 'minor', 'Encontrado na descarga da cegonha QWX8T07', now() - interval '80 minutes');
  INSERT INTO cargo_vehicles (id, tenant_id, facility_id, vin, model, category, length_m, weight_t, flow, vessel_visit_id, customs_released, storage_unit_id, status, arrived_at)
  SELECT md5('veh-op06-' || k)::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', '9BWDK' || upper(substr(md5('veh-op06-' || k), 1, 12)), (ARRAY['Hatch 1.0 · branco','Sedan 1.6 · prata','SUV compacto · preto','Picape média · cinza','Hatch 1.0 · vermelho','SUV médio · azul'])[1 + k % 6], 'light', NULL, NULL, 'export', '7e000000-0000-0000-0000-000000000003', true, CASE WHEN k <= 0 THEN md5('veh-lane-L12')::uuid WHEN k <= 0 THEN md5('veh-lane-L08')::uuid END, CASE WHEN k <= 0 THEN 'held' WHEN k <= 0 THEN 'in_yard' ELSE 'expected' END, CASE WHEN k <= 0 THEN now() - ((60 - k) || ' minutes')::interval END
    FROM generate_series(1, 11) k;
  INSERT INTO carrier_load_items (tenant_id, truck_operation_id, cargo_vehicle_id, direction, status, seq, scanned_at, ramp_equipment_id)
  SELECT '11111111-1111-1111-1111-111111111111', 'b1000000-0000-0000-0003-000000000006', md5('veh-op06-' || k)::uuid, 'unload', CASE WHEN k <= 0 THEN 'damaged' WHEN k <= 0 THEN 'done' ELSE 'pending' END, k,
         CASE WHEN k <= 0 THEN now() - ((60 - k) || ' minutes')::interval END, NULL
    FROM generate_series(1, 11) k;
  INSERT INTO cargo_vehicles (id, tenant_id, facility_id, vin, model, category, length_m, weight_t, flow, vessel_visit_id, customs_released, storage_unit_id, status, arrived_at)
  SELECT md5('veh-op07-' || k)::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', '9BWDK' || upper(substr(md5('veh-op07-' || k), 1, 12)), 'Colheitadeira', 'harvester', 11.2, 16.8, 'export', '7e000000-0000-0000-0000-000000000003', true, CASE WHEN k <= 0 THEN md5('veh-lane-L12')::uuid WHEN k <= 1 THEN md5('veh-spot-H1-4')::uuid END, CASE WHEN k <= 0 THEN 'held' WHEN k <= 1 THEN 'in_yard' ELSE 'expected' END, CASE WHEN k <= 1 THEN now() - ((60 - k) || ' minutes')::interval END
    FROM generate_series(1, 2) k;
  INSERT INTO carrier_load_items (tenant_id, truck_operation_id, cargo_vehicle_id, direction, status, seq, scanned_at, ramp_equipment_id)
  SELECT '11111111-1111-1111-1111-111111111111', 'b1000000-0000-0000-0003-000000000007', md5('veh-op07-' || k)::uuid, 'unload', CASE WHEN k <= 0 THEN 'damaged' WHEN k <= 1 THEN 'done' ELSE 'pending' END, k,
         CASE WHEN k <= 1 THEN now() - ((60 - k) || ' minutes')::interval END, md5('veh-ramp-P1')::uuid
    FROM generate_series(1, 2) k;
  INSERT INTO storage_measurements (storage_unit_id, tenant_id, measured_at, source, quantity_obs, quantity_20c, temperature_c, density) VALUES
   (md5('liq-tank-TQ-01')::uuid, '11111111-1111-1111-1111-111111111111', (today + time '06:00') AT TIME ZONE 'America/Sao_Paulo', 'manual', 3820, 3820, 27.4, 0.842),
   (md5('liq-tank-TQ-02')::uuid, '11111111-1111-1111-1111-111111111111', (today + time '06:00') AT TIME ZONE 'America/Sao_Paulo', 'manual', 1260, 1260, 26.9, 0.841),
   (md5('liq-tank-TQ-03')::uuid, '11111111-1111-1111-1111-111111111111', (today + time '06:00') AT TIME ZONE 'America/Sao_Paulo', 'manual', 2950, 2950, 26.1, 0.745),
   (md5('liq-tank-TQ-04')::uuid, '11111111-1111-1111-1111-111111111111', (today + time '06:00') AT TIME ZONE 'America/Sao_Paulo', 'manual', 3755, 3755, 25.8, 0.809),
   (md5('liq-tank-TQ-05')::uuid, '11111111-1111-1111-1111-111111111111', (today + time '06:00') AT TIME ZONE 'America/Sao_Paulo', 'manual', 640, 640, 25.5, 0.791),
   (md5('liq-tank-TQ-06')::uuid, '11111111-1111-1111-1111-111111111111', (today + time '06:00') AT TIME ZONE 'America/Sao_Paulo', 'manual', 410, 410, 27.0, 0.851),
   (md5('liq-tank-TQ-07')::uuid, '11111111-1111-1111-1111-111111111111', (today + time '06:00') AT TIME ZONE 'America/Sao_Paulo', 'manual', 980, 980, 28.2, 0.88),
   (md5('liq-tank-TQ-08')::uuid, '11111111-1111-1111-1111-111111111111', (today + time '06:00') AT TIME ZONE 'America/Sao_Paulo', 'manual', 0, 0, NULL, NULL)
  ON CONFLICT DO NOTHING;
  INSERT INTO truck_operations (id, tenant_id, facility_id, op_number, kind, direction, status, scheduled_at, vehicle_plate, trailer_plate, carrier_company_id, driver_name, product_id, document, compartments, planned_qty, done_qty, checklist, tare_kg, gross_kg, equipment_id, arrived_at, called_at, started_at, finished_at, left_at) VALUES
   ('b1000000-0000-0000-0003-000000000011', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'TK-0101', 'liquid', 'load', 'running', (today + time '14:50') AT TIME ZONE 'America/Sao_Paulo', 'ABC1D23', 'TQK4E56', (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'Transportadora Alfa'), 'Marcos Oliveira', (SELECT id FROM products WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'DIESEL_S10'), 'Ordem 88412', ARRAY[9, 9, 9, 9, 9]::numeric[], 45, 27, '{"ppe": true, "extinguishers": true, "mopp": true, "seals": true}'::jsonb, 15840, NULL, md5('liq-skid-SK-01')::uuid, (today + time '14:50') AT TIME ZONE 'America/Sao_Paulo', (today + time '14:50') AT TIME ZONE 'America/Sao_Paulo' + interval '10 minutes', (today + time '14:50') AT TIME ZONE 'America/Sao_Paulo' + interval '10 minutes', NULL, NULL),
   ('b1000000-0000-0000-0003-000000000012', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'TK-0102', 'liquid', 'load', 'running', (today + time '15:10') AT TIME ZONE 'America/Sao_Paulo', 'FRT2G34', 'TQL5H67', (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'Litoral Express'), 'Ana Souza', (SELECT id FROM products WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'GASOLINA_A'), 'Ordem 88419', ARRAY[10, 10, 10]::numeric[], 30, 8, '{"ppe": true, "extinguishers": true, "mopp": true, "seals": true}'::jsonb, 15840, NULL, md5('liq-skid-SK-02')::uuid, (today + time '15:10') AT TIME ZONE 'America/Sao_Paulo', (today + time '15:10') AT TIME ZONE 'America/Sao_Paulo' + interval '10 minutes', (today + time '15:10') AT TIME ZONE 'America/Sao_Paulo' + interval '10 minutes', NULL, NULL),
   ('b1000000-0000-0000-0003-000000000013', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'TK-0103', 'liquid', 'unload', 'running', (today + time '15:00') AT TIME ZONE 'America/Sao_Paulo', 'JKL3M45', 'TQM6N78', (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'Via Porto Cargas'), 'Paulo Lima', (SELECT id FROM products WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'ETANOL_ANI'), 'NF-e 35.112 · usina', ARRAY[8, 8, 8, 8, 8]::numeric[], 40, 15, '{"ppe": true, "extinguishers": true, "mopp": true, "seals": true}'::jsonb, 15840, NULL, md5('liq-skid-SK-05')::uuid, (today + time '15:00') AT TIME ZONE 'America/Sao_Paulo', (today + time '15:00') AT TIME ZONE 'America/Sao_Paulo' + interval '10 minutes', (today + time '15:00') AT TIME ZONE 'America/Sao_Paulo' + interval '10 minutes', NULL, NULL),
   ('b1000000-0000-0000-0003-000000000014', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'TK-0104', 'liquid', 'load', 'waiting', (today + time '15:25') AT TIME ZONE 'America/Sao_Paulo', 'NOP4Q56', 'TQN7R89', (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'Rodolog Sul'), 'Luís Fernandes', (SELECT id FROM products WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'DIESEL_S500'), 'Ordem 88430', ARRAY[10, 10, 10]::numeric[], 30, 0, '{"ppe": true, "extinguishers": true, "mopp": true, "seals": false}'::jsonb, NULL, NULL, NULL, (today + time '15:25') AT TIME ZONE 'America/Sao_Paulo', NULL, NULL, NULL, NULL),
   ('b1000000-0000-0000-0003-000000000015', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'TK-0105', 'liquid', 'unload', 'waiting', (today + time '15:28') AT TIME ZONE 'America/Sao_Paulo', 'STU5V67', 'TQO8S90', (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'TransCais'), 'Carlos Mendes', (SELECT id FROM products WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'BIODIESEL'), 'NF-e 9.871 · biodiesel', ARRAY[7, 7, 7, 7, 7]::numeric[], 35, 0, '{"ppe": true, "extinguishers": true, "mopp": true, "seals": true}'::jsonb, 15840, NULL, NULL, (today + time '15:28') AT TIME ZONE 'America/Sao_Paulo', NULL, NULL, NULL, NULL),
   ('b1000000-0000-0000-0003-000000000016', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'TK-0106', 'liquid', 'load', 'done', (today + time '13:20') AT TIME ZONE 'America/Sao_Paulo', 'WXY6Z78', 'TQP9T01', (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'Litoral Express'), 'João P. Santos', (SELECT id FROM products WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'ETANOL_HID'), 'NF-e 88.402 emitida', ARRAY[9, 9, 9, 9, 9]::numeric[], 45, 45, '{"ppe": true, "extinguishers": true, "mopp": true, "seals": true}'::jsonb, 15840, 52300, md5('liq-skid-SK-03')::uuid, (today + time '13:20') AT TIME ZONE 'America/Sao_Paulo', (today + time '13:20') AT TIME ZONE 'America/Sao_Paulo' + interval '10 minutes', (today + time '13:20') AT TIME ZONE 'America/Sao_Paulo' + interval '10 minutes', (today + time '13:20') AT TIME ZONE 'America/Sao_Paulo' + interval '50 minutes', (today + time '13:20') AT TIME ZONE 'America/Sao_Paulo' + interval '50 minutes');
  INSERT INTO stock_movements (tenant_id, facility_id, storage_unit_id, product_id, movement_type, quantity, uom, quantity_20c, equipment_id, notes, occurred_at)
  VALUES ('11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', md5('liq-tank-TQ-04')::uuid, (SELECT id FROM products WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'ETANOL_HID'), 'dispatch', 45, 'm3', 45, md5('liq-skid-SK-03')::uuid, 'seed-liq TK-0106', (today + time '14:10') AT TIME ZONE 'America/Sao_Paulo');
END $vl$;

UPDATE document_sequences SET next_value = GREATEST(next_value, 200)
 WHERE facility_id = 'f1111111-0000-0000-0000-000000000001' AND doc_type IN ('vehicle_op', 'liquid_op');


-- ---------------------------------------------------------------------
-- Granéis sólidos e ferrovia (migração 019): tombadores, silos, bicas e tulhas; linhas, vagões e composições
-- ---------------------------------------------------------------------
INSERT INTO companies (tenant_id, company_type, legal_name, trade_name, cnpj, city, uf, status) VALUES
 ('11111111-1111-1111-1111-111111111111', 'cargo_owner', 'Cooperativa Agrícola Planalto', 'Coop. Planalto', '50007110000153', 'Santos', 'SP', 'active'),
 ('11111111-1111-1111-1111-111111111111', 'cargo_owner', 'Fazenda Boa Vista Ltda.', 'Fazenda Boa Vista', '50007163000174', 'Santos', 'SP', 'active'),
 ('11111111-1111-1111-1111-111111111111', 'cargo_owner', 'Trading Atlântica de Grãos S.A.', 'Trading Atlântica', '50007216000157', 'Santos', 'SP', 'active'),
 ('11111111-1111-1111-1111-111111111111', 'cargo_owner', 'Ração Sul Nutrição Animal Ltda.', 'Ração Sul', '50007269000178', 'Santos', 'SP', 'active'),
 ('11111111-1111-1111-1111-111111111111', 'cargo_owner', 'Avícola Vale Ltda.', 'Avícola Vale', '50007322000130', 'Santos', 'SP', 'active'),
 ('11111111-1111-1111-1111-111111111111', 'cargo_owner', 'Usina Vale Verde Açúcar e Etanol S.A.', 'Usina Vale Verde', '50007375000151', 'Santos', 'SP', 'active'),
 ('11111111-1111-1111-1111-111111111111', 'rail_operator', 'Malha Litoral Ferrovias S.A.', 'Malha Litoral', '50007428000134', 'Santos', 'SP', 'active')
ON CONFLICT DO NOTHING;
INSERT INTO facility_areas (id, tenant_id, facility_id, code, name, area_type, status) VALUES
 ('a0000000-0000-0000-0005-000000000001', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'TOMB', 'Tombadores e moegas', 'dumper_station', 'available'),
 ('a0000000-0000-0000-0005-000000000002', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'SILOS', 'Silos de armazenagem', 'silo_farm', 'available'),
 ('a0000000-0000-0000-0005-000000000003', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'EXPED', 'Expedição de grãos – bicas e tulhas', 'loadout_station', 'available')
ON CONFLICT (id) DO NOTHING;
INSERT INTO storage_units (id, tenant_id, facility_id, area_id, parent_id, code, unit_type, capacity, uom, product_id, high_level_pct, attrs) VALUES
 (md5('gr-unit-SA-01')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0005-000000000002', NULL, 'SA-01', 'silo', 10000, 't', (SELECT id FROM products WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'SOJA'), 90, '{"maxTempC": 30}'),
 (md5('gr-unit-SA-02')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0005-000000000002', NULL, 'SA-02', 'silo', 10000, 't', (SELECT id FROM products WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'SOJA'), 90, '{"maxTempC": 30}'),
 (md5('gr-unit-SA-03')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0005-000000000002', NULL, 'SA-03', 'silo', 10000, 't', (SELECT id FROM products WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'MILHO'), 90, '{"maxTempC": 30}'),
 (md5('gr-unit-SA-04')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0005-000000000002', NULL, 'SA-04', 'silo', 10000, 't', (SELECT id FROM products WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'MILHO'), 90, '{"maxTempC": 30}'),
 (md5('gr-unit-SA-05')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0005-000000000002', NULL, 'SA-05', 'silo', 6000, 't', (SELECT id FROM products WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'FARELO_SOJA'), 90, '{"maxTempC": 30}'),
 (md5('gr-unit-SA-06')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0005-000000000002', NULL, 'SA-06', 'silo', 6000, 't', (SELECT id FROM products WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'TRIGO'), 90, '{"maxTempC": 30}'),
 (md5('gr-unit-SE-01')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0005-000000000003', md5('gr-unit-SA-01')::uuid, 'SE-01', 'loadout_bin', 500, 't', (SELECT id FROM products WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'SOJA'), 95, '{}'),
 (md5('gr-unit-SE-02')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0005-000000000003', md5('gr-unit-SA-03')::uuid, 'SE-02', 'loadout_bin', 500, 't', (SELECT id FROM products WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'MILHO'), 95, '{}'),
 (md5('gr-unit-TU-01')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0005-000000000003', md5('gr-unit-SA-05')::uuid, 'TU-01', 'gravity_bin', 120, 't', (SELECT id FROM products WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'FARELO_SOJA'), 95, '{}'),
 (md5('gr-unit-TU-02')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0005-000000000003', md5('gr-unit-SA-02')::uuid, 'TU-02', 'gravity_bin', 120, 't', (SELECT id FROM products WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'SOJA'), 95, '{}')
ON CONFLICT (id) DO NOTHING;
INSERT INTO equipment (id, tenant_id, facility_id, area_id, code, equipment_type, mode, source_unit_id, target_unit_id, nominal_rate, rate_uom, status, status_reason, attrs) VALUES
 (md5('gr-eq-T1')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0005-000000000001', 'T1', 'truck_dumper', 'unload', NULL, md5('gr-unit-SA-02')::uuid, 300, 't/h', 'available', NULL, '{"hopper": "M1", "hopperT": 150}'),
 (md5('gr-eq-T2')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0005-000000000001', 'T2', 'truck_dumper', 'unload', NULL, md5('gr-unit-SA-03')::uuid, 300, 't/h', 'available', NULL, '{"hopper": "M2", "hopperT": 150}'),
 (md5('gr-eq-T3')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0005-000000000001', 'T3', 'truck_dumper', 'unload', NULL, md5('gr-unit-SA-01')::uuid, 300, 't/h', 'maintenance', 'Pistão hidráulico em manutenção', '{"hopper": "M3", "hopperT": 150}'),
 (md5('gr-eq-SE-01')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0005-000000000003', 'SE-01', 'telescopic_spout', 'load', md5('gr-unit-SE-01')::uuid, NULL, 500, 't/h', 'available', NULL, '{}'),
 (md5('gr-eq-SE-02')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0005-000000000003', 'SE-02', 'telescopic_spout', 'load', md5('gr-unit-SE-02')::uuid, NULL, 500, 't/h', 'available', NULL, '{}'),
 (md5('gr-eq-TU-01')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0005-000000000003', 'TU-01', 'gravity_chute', 'load', md5('gr-unit-TU-01')::uuid, NULL, 400, 't/h', 'available', NULL, '{}'),
 (md5('gr-eq-TU-02')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0005-000000000003', 'TU-02', 'gravity_chute', 'load', md5('gr-unit-TU-02')::uuid, NULL, 400, 't/h', 'available', NULL, '{}'),
 (md5('gr-eq-RS-02')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000009', 'RS-02', 'reach_stacker', 'both', NULL, NULL, 22, 'moves/h', 'available', NULL, '{}'),
 (md5('gr-eq-BR-01')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000009', 'BR-01', 'rail_loading_spout', 'load', md5('gr-unit-SE-01')::uuid, NULL, 800, 't/h', 'available', NULL, '{}'),
 (md5('gr-eq-BD-1')::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000009', 'BD-1', 'rail_unloading_arm', 'unload', NULL, md5('liq-tank-TQ-05')::uuid, 120, 'm3/h', 'available', NULL, '{}')
ON CONFLICT (id) DO NOTHING;
INSERT INTO locomotives (id, tenant_id, operator_company_id, number, model, power_hp, status) VALUES
 ('c0c00000-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111', (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'FerroSul'), '9117', 'AC44i', 4400, 'active'),
 ('c0c00000-0000-0000-0000-000000000003', '11111111-1111-1111-1111-111111111111', (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'Malha Litoral'), '7740', 'SD70ACe', 4300, 'active')
ON CONFLICT (id) DO NOTHING;
INSERT INTO rail_tracks (id, tenant_id, facility_id, area_id, code, name, purpose, usable_length_m, max_wagons, gauge, main_equipment_id, status) VALUES
 ('7a000000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000009', 'L1', 'Linha 1 – contêineres', 'container_loading', 640, 30, 'broad', md5('gr-eq-RS-02')::uuid, 'active'),
 ('7a000000-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000009', 'L2', 'Linha 2 – grãos (bica SE-01)', 'dry_bulk_loading', 620, 30, 'broad', md5('gr-eq-BR-01')::uuid, 'active'),
 ('7a000000-0000-0000-0000-000000000003', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000009', 'L3', 'Linha 3 – descarga de vagões-tanque', 'liquid_unloading', 420, 20, 'broad', md5('gr-eq-BD-1')::uuid, 'active'),
 ('7a000000-0000-0000-0000-000000000004', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000009', 'L4', 'Linha 4 – estacionamento e oficina', 'workshop', 300, 15, 'broad', NULL, 'active')
ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, purpose = EXCLUDED.purpose, usable_length_m = EXCLUDED.usable_length_m, max_wagons = EXCLUDED.max_wagons, main_equipment_id = EXCLUDED.main_equipment_id;
INSERT INTO wagons (id, tenant_id, number, wagon_type_id, owner_company_id, tare_t, status) VALUES
 (md5('rail-wg-PQD 701210-2')::uuid, '11111111-1111-1111-1111-111111111111', 'PQD 701210-2', (SELECT id FROM wagon_types WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'PQD'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'FerroSul'), 22, 'available'),
 (md5('rail-wg-PQD 701218-5')::uuid, '11111111-1111-1111-1111-111111111111', 'PQD 701218-5', (SELECT id FROM wagon_types WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'PQD'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'FerroSul'), 22, 'available'),
 (md5('rail-wg-PQD 701233-4')::uuid, '11111111-1111-1111-1111-111111111111', 'PQD 701233-4', (SELECT id FROM wagon_types WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'PQD'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'FerroSul'), 22, 'available'),
 (md5('rail-wg-PQD 701241-1')::uuid, '11111111-1111-1111-1111-111111111111', 'PQD 701241-1', (SELECT id FROM wagon_types WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'PQD'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'FerroSul'), 22, 'available'),
 (md5('rail-wg-PQD 701256-0')::uuid, '11111111-1111-1111-1111-111111111111', 'PQD 701256-0', (SELECT id FROM wagon_types WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'PQD'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'FerroSul'), 22, 'available'),
 (md5('rail-wg-PQD 701262-7')::uuid, '11111111-1111-1111-1111-111111111111', 'PQD 701262-7', (SELECT id FROM wagon_types WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'PQD'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'FerroSul'), 22, 'available'),
 (md5('rail-wg-HFE 640118-3')::uuid, '11111111-1111-1111-1111-111111111111', 'HFE 640118-3', (SELECT id FROM wagon_types WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'HFE'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'FerroSul'), 26, 'available'),
 (md5('rail-wg-HFE 640125-6')::uuid, '11111111-1111-1111-1111-111111111111', 'HFE 640125-6', (SELECT id FROM wagon_types WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'HFE'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'FerroSul'), 26, 'available'),
 (md5('rail-wg-HFE 640131-0')::uuid, '11111111-1111-1111-1111-111111111111', 'HFE 640131-0', (SELECT id FROM wagon_types WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'HFE'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'FerroSul'), 26, 'available'),
 (md5('rail-wg-HFE 640144-2')::uuid, '11111111-1111-1111-1111-111111111111', 'HFE 640144-2', (SELECT id FROM wagon_types WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'HFE'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'FerroSul'), 26, 'available'),
 (md5('rail-wg-HFE 640150-7')::uuid, '11111111-1111-1111-1111-111111111111', 'HFE 640150-7', (SELECT id FROM wagon_types WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'HFE'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'FerroSul'), 26, 'available'),
 (md5('rail-wg-HFE 640163-9')::uuid, '11111111-1111-1111-1111-111111111111', 'HFE 640163-9', (SELECT id FROM wagon_types WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'HFE'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'FerroSul'), 26, 'available'),
 (md5('rail-wg-TCT 820301-5')::uuid, '11111111-1111-1111-1111-111111111111', 'TCT 820301-5', (SELECT id FROM wagon_types WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'TCT'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'Malha Litoral'), 30, 'available'),
 (md5('rail-wg-TCT 820312-1')::uuid, '11111111-1111-1111-1111-111111111111', 'TCT 820312-1', (SELECT id FROM wagon_types WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'TCT'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'Malha Litoral'), 30, 'available'),
 (md5('rail-wg-TCT 820327-8')::uuid, '11111111-1111-1111-1111-111111111111', 'TCT 820327-8', (SELECT id FROM wagon_types WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'TCT'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'Malha Litoral'), 30, 'available'),
 (md5('rail-wg-TCT 820335-3')::uuid, '11111111-1111-1111-1111-111111111111', 'TCT 820335-3', (SELECT id FROM wagon_types WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'TCT'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'Malha Litoral'), 30, 'available'),
 (md5('rail-wg-TCT 820349-0')::uuid, '11111111-1111-1111-1111-111111111111', 'TCT 820349-0', (SELECT id FROM wagon_types WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'TCT'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'Malha Litoral'), 30, 'available'),
 (md5('rail-wg-HFE 640210-0')::uuid, '11111111-1111-1111-1111-111111111111', 'HFE 640210-0', (SELECT id FROM wagon_types WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'HFE'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'FerroSul'), 26, 'available'),
 (md5('rail-wg-HFE 640213-1')::uuid, '11111111-1111-1111-1111-111111111111', 'HFE 640213-1', (SELECT id FROM wagon_types WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'HFE'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'FerroSul'), 26, 'available'),
 (md5('rail-wg-HFE 640216-2')::uuid, '11111111-1111-1111-1111-111111111111', 'HFE 640216-2', (SELECT id FROM wagon_types WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'HFE'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'FerroSul'), 26, 'available'),
 (md5('rail-wg-HFE 640219-3')::uuid, '11111111-1111-1111-1111-111111111111', 'HFE 640219-3', (SELECT id FROM wagon_types WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'HFE'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'FerroSul'), 26, 'available'),
 (md5('rail-wg-HFE 640222-4')::uuid, '11111111-1111-1111-1111-111111111111', 'HFE 640222-4', (SELECT id FROM wagon_types WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'HFE'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'FerroSul'), 26, 'available'),
 (md5('rail-wg-HFE 640225-5')::uuid, '11111111-1111-1111-1111-111111111111', 'HFE 640225-5', (SELECT id FROM wagon_types WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'HFE'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'FerroSul'), 26, 'available'),
 (md5('rail-wg-HFE 640228-6')::uuid, '11111111-1111-1111-1111-111111111111', 'HFE 640228-6', (SELECT id FROM wagon_types WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'HFE'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'FerroSul'), 26, 'available'),
 (md5('rail-wg-HFE 640231-7')::uuid, '11111111-1111-1111-1111-111111111111', 'HFE 640231-7', (SELECT id FROM wagon_types WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'HFE'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'FerroSul'), 26, 'available'),
 (md5('rail-wg-HFE 640234-8')::uuid, '11111111-1111-1111-1111-111111111111', 'HFE 640234-8', (SELECT id FROM wagon_types WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'HFE'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'FerroSul'), 26, 'available'),
 (md5('rail-wg-HFE 640237-9')::uuid, '11111111-1111-1111-1111-111111111111', 'HFE 640237-9', (SELECT id FROM wagon_types WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'HFE'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'FerroSul'), 26, 'available'),
 (md5('rail-wg-HFE 640240-0')::uuid, '11111111-1111-1111-1111-111111111111', 'HFE 640240-0', (SELECT id FROM wagon_types WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'HFE'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'FerroSul'), 26, 'available'),
 (md5('rail-wg-HFE 640243-1')::uuid, '11111111-1111-1111-1111-111111111111', 'HFE 640243-1', (SELECT id FROM wagon_types WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'HFE'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'FerroSul'), 26, 'available'),
 (md5('rail-wg-HFE 640246-2')::uuid, '11111111-1111-1111-1111-111111111111', 'HFE 640246-2', (SELECT id FROM wagon_types WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'HFE'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'FerroSul'), 26, 'available'),
 (md5('rail-wg-HFE 640249-3')::uuid, '11111111-1111-1111-1111-111111111111', 'HFE 640249-3', (SELECT id FROM wagon_types WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'HFE'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'FerroSul'), 26, 'available'),
 (md5('rail-wg-HFE 640252-4')::uuid, '11111111-1111-1111-1111-111111111111', 'HFE 640252-4', (SELECT id FROM wagon_types WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'HFE'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'FerroSul'), 26, 'available'),
 (md5('rail-wg-HFE 640255-5')::uuid, '11111111-1111-1111-1111-111111111111', 'HFE 640255-5', (SELECT id FROM wagon_types WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'HFE'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'FerroSul'), 26, 'available'),
 (md5('rail-wg-HFE 640258-6')::uuid, '11111111-1111-1111-1111-111111111111', 'HFE 640258-6', (SELECT id FROM wagon_types WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'HFE'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'FerroSul'), 26, 'available'),
 (md5('rail-wg-HFE 640261-7')::uuid, '11111111-1111-1111-1111-111111111111', 'HFE 640261-7', (SELECT id FROM wagon_types WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'HFE'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'FerroSul'), 26, 'available'),
 (md5('rail-wg-HFE 640264-8')::uuid, '11111111-1111-1111-1111-111111111111', 'HFE 640264-8', (SELECT id FROM wagon_types WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'HFE'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'FerroSul'), 26, 'available'),
 (md5('rail-wg-HFE 640267-9')::uuid, '11111111-1111-1111-1111-111111111111', 'HFE 640267-9', (SELECT id FROM wagon_types WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'HFE'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'FerroSul'), 26, 'available'),
 (md5('rail-wg-HFE 640270-0')::uuid, '11111111-1111-1111-1111-111111111111', 'HFE 640270-0', (SELECT id FROM wagon_types WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'HFE'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'FerroSul'), 26, 'available'),
 (md5('rail-wg-HFE 640273-1')::uuid, '11111111-1111-1111-1111-111111111111', 'HFE 640273-1', (SELECT id FROM wagon_types WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'HFE'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'FerroSul'), 26, 'available'),
 (md5('rail-wg-HFE 640276-2')::uuid, '11111111-1111-1111-1111-111111111111', 'HFE 640276-2', (SELECT id FROM wagon_types WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'HFE'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'FerroSul'), 26, 'available'),
 (md5('rail-wg-HFE 640279-3')::uuid, '11111111-1111-1111-1111-111111111111', 'HFE 640279-3', (SELECT id FROM wagon_types WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'HFE'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'FerroSul'), 26, 'available'),
 (md5('rail-wg-FHD 512077-4')::uuid, '11111111-1111-1111-1111-111111111111', 'FHD 512077-4', (SELECT id FROM wagon_types WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'FHD'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'FerroSul'), 24, 'available'),
 (md5('rail-wg-FHD 512081-9')::uuid, '11111111-1111-1111-1111-111111111111', 'FHD 512081-9', (SELECT id FROM wagon_types WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'FHD'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'FerroSul'), 24, 'available'),
 (md5('rail-wg-PQD 701274-3')::uuid, '11111111-1111-1111-1111-111111111111', 'PQD 701274-3', (SELECT id FROM wagon_types WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'PQD'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'FerroSul'), 22, 'available')
ON CONFLICT (id) DO NOTHING;

-- caminhões graneleiros e composições de exemplo de hoje: num dia novo são recriados do zero
DO $gr$
DECLARE today date := (now() AT TIME ZONE 'America/Sao_Paulo')::date;
BEGIN
  IF EXISTS (SELECT 1 FROM truck_operations WHERE id = 'b1000000-0000-0000-0005-000000000001'
              AND (scheduled_at AT TIME ZONE 'America/Sao_Paulo')::date = today)
     AND EXISTS (SELECT 1 FROM trains WHERE id = 'c7000000-0000-0000-0000-000000000001'
              AND (scheduled_at AT TIME ZONE 'America/Sao_Paulo')::date = today) THEN
    RETURN;
  END IF;
  DELETE FROM truck_operations WHERE id::text LIKE 'b1000000-0000-0000-0005-%';
  DELETE FROM stock_movements WHERE notes LIKE 'seed-gr%' OR notes LIKE 'seed-rail%';
  INSERT INTO storage_measurements (storage_unit_id, tenant_id, measured_at, source, quantity_obs) VALUES
   (md5('gr-unit-SA-01')::uuid, '11111111-1111-1111-1111-111111111111', ((today + time '06:00') AT TIME ZONE 'America/Sao_Paulo'), 'manual', 8000),
   (md5('gr-unit-SA-02')::uuid, '11111111-1111-1111-1111-111111111111', ((today + time '06:00') AT TIME ZONE 'America/Sao_Paulo'), 'manual', 6200),
   (md5('gr-unit-SA-03')::uuid, '11111111-1111-1111-1111-111111111111', ((today + time '06:00') AT TIME ZONE 'America/Sao_Paulo'), 'manual', 4100),
   (md5('gr-unit-SA-04')::uuid, '11111111-1111-1111-1111-111111111111', ((today + time '06:00') AT TIME ZONE 'America/Sao_Paulo'), 'manual', 9300),
   (md5('gr-unit-SA-05')::uuid, '11111111-1111-1111-1111-111111111111', ((today + time '06:00') AT TIME ZONE 'America/Sao_Paulo'), 'manual', 2600),
   (md5('gr-unit-SA-06')::uuid, '11111111-1111-1111-1111-111111111111', ((today + time '06:00') AT TIME ZONE 'America/Sao_Paulo'), 'manual', 900),
   (md5('gr-unit-SE-01')::uuid, '11111111-1111-1111-1111-111111111111', ((today + time '06:00') AT TIME ZONE 'America/Sao_Paulo'), 'manual', 380),
   (md5('gr-unit-SE-02')::uuid, '11111111-1111-1111-1111-111111111111', ((today + time '06:00') AT TIME ZONE 'America/Sao_Paulo'), 'manual', 156.5),
   (md5('gr-unit-TU-01')::uuid, '11111111-1111-1111-1111-111111111111', ((today + time '06:00') AT TIME ZONE 'America/Sao_Paulo'), 'manual', 85),
   (md5('gr-unit-TU-02')::uuid, '11111111-1111-1111-1111-111111111111', ((today + time '06:00') AT TIME ZONE 'America/Sao_Paulo'), 'manual', 0)
  ON CONFLICT DO NOTHING;
  INSERT INTO storage_measurements (storage_unit_id, tenant_id, measured_at, source, temperature_c) VALUES
   (md5('gr-unit-SA-01')::uuid, '11111111-1111-1111-1111-111111111111', ((today + time '06:30') AT TIME ZONE 'America/Sao_Paulo'), 'thermometry', 24),
   (md5('gr-unit-SA-02')::uuid, '11111111-1111-1111-1111-111111111111', ((today + time '06:30') AT TIME ZONE 'America/Sao_Paulo'), 'thermometry', 26),
   (md5('gr-unit-SA-03')::uuid, '11111111-1111-1111-1111-111111111111', ((today + time '06:30') AT TIME ZONE 'America/Sao_Paulo'), 'thermometry', 25),
   (md5('gr-unit-SA-04')::uuid, '11111111-1111-1111-1111-111111111111', ((today + time '06:30') AT TIME ZONE 'America/Sao_Paulo'), 'thermometry', 31),
   (md5('gr-unit-SA-05')::uuid, '11111111-1111-1111-1111-111111111111', ((today + time '06:30') AT TIME ZONE 'America/Sao_Paulo'), 'thermometry', 27),
   (md5('gr-unit-SA-06')::uuid, '11111111-1111-1111-1111-111111111111', ((today + time '06:30') AT TIME ZONE 'America/Sao_Paulo'), 'thermometry', 22)
  ON CONFLICT DO NOTHING;
  INSERT INTO truck_operations (id, tenant_id, facility_id, op_number, kind, direction, status, scheduled_at, vehicle_plate, carrier_company_id, owner_company_id, driver_name, product_id, document, planned_qty, done_qty, gross_kg, tare_kg, equipment_id, storage_unit_id, arrived_at, called_at, started_at, finished_at, left_at) VALUES
   ('b1000000-0000-0000-0005-000000000001', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'GR-0101', 'drybulk', 'unload', 'running', ((today + time '14:30') AT TIME ZONE 'America/Sao_Paulo'), 'GRA1A11', (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'Rodolog Sul'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'Agro Cerrado'), 'Marcos Oliveira', (SELECT id FROM products WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'SOJA'), 'NF-e 12.344', 40.2, 24.0, 57400, NULL, md5('gr-eq-T1')::uuid, md5('gr-unit-SA-02')::uuid, ((today + time '14:30') AT TIME ZONE 'America/Sao_Paulo'), ((today + time '14:30') AT TIME ZONE 'America/Sao_Paulo') + interval '12 minutes', ((today + time '14:30') AT TIME ZONE 'America/Sao_Paulo') + interval '12 minutes', NULL, NULL),
   ('b1000000-0000-0000-0005-000000000002', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'GR-0102', 'drybulk', 'unload', 'waiting', ((today + time '15:05') AT TIME ZONE 'America/Sao_Paulo'), 'GRA2B22', (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'TransCais'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'Coop. Planalto'), 'Ana Ribeiro', (SELECT id FROM products WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'MILHO'), 'NF-e 8.912', 35.2, 0, 52000, NULL, NULL, NULL, ((today + time '15:05') AT TIME ZONE 'America/Sao_Paulo'), NULL, NULL, NULL, NULL),
   ('b1000000-0000-0000-0005-000000000003', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'GR-0103', 'drybulk', 'unload', 'waiting', ((today + time '15:20') AT TIME ZONE 'America/Sao_Paulo'), 'GRA3C33', (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'Litoral Express'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'Fazenda Boa Vista'), 'Paulo Lima', (SELECT id FROM products WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'SOJA'), 'NF-e 2.207', 38.1, 0, 55100, NULL, NULL, NULL, ((today + time '15:20') AT TIME ZONE 'America/Sao_Paulo'), NULL, NULL, NULL, NULL),
   ('b1000000-0000-0000-0005-000000000004', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'GR-0104', 'drybulk', 'load', 'running', ((today + time '14:50') AT TIME ZONE 'America/Sao_Paulo'), 'EXP4D44', (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'Via Porto Cargas'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'Trading Atlântica'), 'Carlos Mendes', (SELECT id FROM products WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'SOJA'), 'Ordem 5.510', 37.0, 22.0, NULL, 16900, md5('gr-eq-SE-01')::uuid, md5('gr-unit-SE-01')::uuid, ((today + time '14:50') AT TIME ZONE 'America/Sao_Paulo'), ((today + time '14:50') AT TIME ZONE 'America/Sao_Paulo') + interval '12 minutes', ((today + time '14:50') AT TIME ZONE 'America/Sao_Paulo') + interval '12 minutes', NULL, NULL),
   ('b1000000-0000-0000-0005-000000000005', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'GR-0105', 'drybulk', 'load', 'waiting', ((today + time '15:10') AT TIME ZONE 'America/Sao_Paulo'), 'EXP5E55', (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'Transportadora Alfa'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'Ração Sul'), 'Luís Fernandes', (SELECT id FROM products WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'FARELO_SOJA'), 'Ordem 5.518', 32.0, 0, NULL, 15800, NULL, NULL, ((today + time '15:10') AT TIME ZONE 'America/Sao_Paulo'), NULL, NULL, NULL, NULL),
   ('b1000000-0000-0000-0005-000000000006', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'GR-0106', 'drybulk', 'load', 'waiting', ((today + time '15:25') AT TIME ZONE 'America/Sao_Paulo'), 'EXP7G77', (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'Rodolog Sul'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'Avícola Vale'), 'Rita Souza', (SELECT id FROM products WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'MILHO'), 'Ordem 5.521', 36.0, 0, NULL, 16200, NULL, NULL, ((today + time '15:25') AT TIME ZONE 'America/Sao_Paulo'), NULL, NULL, NULL, NULL),
   ('b1000000-0000-0000-0005-000000000007', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'GR-0107', 'drybulk', 'load', 'done', ((today + time '13:40') AT TIME ZONE 'America/Sao_Paulo'), 'EXP6F66', (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'TransCais'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'Avícola Vale'), 'João P. Santos', (SELECT id FROM products WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'MILHO'), 'NF-e 44.120 emitida', 36.5, 36.5, 52700, 16200, md5('gr-eq-SE-02')::uuid, md5('gr-unit-SE-02')::uuid, ((today + time '13:40') AT TIME ZONE 'America/Sao_Paulo'), ((today + time '13:40') AT TIME ZONE 'America/Sao_Paulo') + interval '12 minutes', ((today + time '13:40') AT TIME ZONE 'America/Sao_Paulo') + interval '12 minutes', ((today + time '13:40') AT TIME ZONE 'America/Sao_Paulo') + interval '40 minutes', ((today + time '13:40') AT TIME ZONE 'America/Sao_Paulo') + interval '40 minutes'),
   ('b1000000-0000-0000-0005-000000000008', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'GR-0108', 'drybulk', 'unload', 'scheduled', ((today + time '17:30') AT TIME ZONE 'America/Sao_Paulo'), 'GRA8H88', (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'Litoral Express'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'Coop. Planalto'), 'Sérgio Prado', (SELECT id FROM products WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'TRIGO'), 'NF-e 9.004', 33.0, 0, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL);
  INSERT INTO quality_samples (tenant_id, truck_operation_id, product_id, sampled_at, method, moisture_pct, impurity_pct, damaged_pct, within_spec, discount_pct, decision) VALUES
   ('11111111-1111-1111-1111-111111111111', 'b1000000-0000-0000-0005-000000000001', (SELECT id FROM products WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'SOJA'), ((today + time '14:35') AT TIME ZONE 'America/Sao_Paulo'), 'calador', 13.1, 0.6, 3.2, true, 0, 'accept'),
   ('11111111-1111-1111-1111-111111111111', 'b1000000-0000-0000-0005-000000000002', (SELECT id FROM products WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'MILHO'), ((today + time '15:12') AT TIME ZONE 'America/Sao_Paulo'), 'calador', 15.2, 0.9, 4.1, false, 1.8, 'send_to_dryer');
  INSERT INTO stock_movements (tenant_id, facility_id, storage_unit_id, product_id, owner_company_id, movement_type, quantity, uom, equipment_id, notes, occurred_at)
  VALUES ('11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', md5('gr-unit-SE-02')::uuid, (SELECT id FROM products WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'MILHO'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'Avícola Vale'), 'dispatch', 36.5, 't', md5('gr-eq-SE-02')::uuid, 'seed-gr GR-0107', ((today + time '14:20') AT TIME ZONE 'America/Sao_Paulo'));
  -- ferrovia: composições do dia
  UPDATE yard_inventory SET out_train_wagon_id = NULL, in_train_wagon_id = NULL, planned_train_id = NULL
   WHERE out_train_wagon_id IN (SELECT id FROM train_wagons WHERE train_id::text LIKE 'c7000000-%') OR planned_train_id::text LIKE 'c7000000-%';
  DELETE FROM rail_documents WHERE train_id::text LIKE 'c7000000-%';
  DELETE FROM stock_movements WHERE train_wagon_id IN (SELECT id FROM train_wagons WHERE train_id::text LIKE 'c7000000-%');
  DELETE FROM weighbridge_tickets WHERE train_wagon_id IN (SELECT id FROM train_wagons WHERE train_id::text LIKE 'c7000000-%');
  DELETE FROM trains WHERE id::text LIKE 'c7000000-%';
  DELETE FROM wagon_loads WHERE yard_inventory_id IN (SELECT id FROM yard_inventory WHERE container_number = ANY (ARRAY['BMOU9341015','SEGU9341028','FSCU9341033','TGHU9341047','MSKU9341050','TGHU9341068','CAIU9341078','MRKU9341085','TCNU9341092']));
  DELETE FROM yard_inventory WHERE container_number = ANY (ARRAY['BMOU9341015','SEGU9341028','FSCU9341033','TGHU9341047','MSKU9341050','TGHU9341068','CAIU9341078','MRKU9341085','TCNU9341092']);
  DELETE FROM damage_reports WHERE wagon_id IN (SELECT id FROM wagons WHERE number = ANY (ARRAY['PQD 701210-2','PQD 701218-5','PQD 701233-4','PQD 701241-1','PQD 701256-0','PQD 701262-7','HFE 640118-3','HFE 640125-6','HFE 640131-0','HFE 640144-2','HFE 640150-7','HFE 640163-9','TCT 820301-5','TCT 820312-1','TCT 820327-8','TCT 820335-3','TCT 820349-0','HFE 640210-0','HFE 640213-1','HFE 640216-2','HFE 640219-3','HFE 640222-4','HFE 640225-5','HFE 640228-6','HFE 640231-7','HFE 640234-8','HFE 640237-9','HFE 640240-0','HFE 640243-1','HFE 640246-2','HFE 640249-3','HFE 640252-4','HFE 640255-5','HFE 640258-6','HFE 640261-7','HFE 640264-8','HFE 640267-9','HFE 640270-0','HFE 640273-1','HFE 640276-2','HFE 640279-3','FHD 512077-4','FHD 512081-9','PQD 701274-3']));
  UPDATE wagons SET status = 'available', current_track_id = NULL, current_position = NULL WHERE number = ANY (ARRAY['PQD 701210-2','PQD 701218-5','PQD 701233-4','PQD 701241-1','PQD 701256-0','PQD 701262-7','HFE 640118-3','HFE 640125-6','HFE 640131-0','HFE 640144-2','HFE 640150-7','HFE 640163-9','TCT 820301-5','TCT 820312-1','TCT 820327-8','TCT 820335-3','TCT 820349-0','HFE 640210-0','HFE 640213-1','HFE 640216-2','HFE 640219-3','HFE 640222-4','HFE 640225-5','HFE 640228-6','HFE 640231-7','HFE 640234-8','HFE 640237-9','HFE 640240-0','HFE 640243-1','HFE 640246-2','HFE 640249-3','HFE 640252-4','HFE 640255-5','HFE 640258-6','HFE 640261-7','HFE 640264-8','HFE 640267-9','HFE 640270-0','HFE 640273-1','HFE 640276-2','HFE 640279-3','FHD 512077-4','FHD 512081-9','PQD 701274-3']);
  INSERT INTO trains (id, tenant_id, facility_id, train_code, operator_company_id, direction, origin_station, destination_station, scheduled_at, arrived_at, departed_at, released_at, max_gross_t, status, notes) VALUES
   ('c7000000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'TRM-4521', (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'FerroSul'), 'outbound', 'Terminal Santos', 'Terminal Interior Norte', ((today + time '18:40') AT TIME ZONE 'America/Sao_Paulo'), NULL, NULL, NULL, 2200, 'forming', NULL),
   ('c7000000-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'TRM-4533', (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'Malha Litoral'), 'inbound', 'Usina Vale Verde', 'Terminal Santos', ((today + time '15:10') AT TIME ZONE 'America/Sao_Paulo'), ((today + time '15:10') AT TIME ZONE 'America/Sao_Paulo'), NULL, NULL, 1600, 'unloading', NULL),
   ('c7000000-0000-0000-0000-000000000003', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'TRM-4540', (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'FerroSul'), 'inbound', 'Terminal Interior Norte', 'Terminal Santos', ((today + time '21:30') AT TIME ZONE 'America/Sao_Paulo'), NULL, NULL, NULL, 2200, 'planned', 'Previsão da ferrovia: 24 vagões plataforma. Lista de vagões ainda não recebida.'),
   ('c7000000-0000-0000-0000-000000000004', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'TRM-4502', (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'FerroSul'), 'outbound', 'Terminal Santos', 'Terminal Interior Norte', ((today + time '11:20') AT TIME ZONE 'America/Sao_Paulo') - interval '50 minutes', NULL, ((today + time '11:20') AT TIME ZONE 'America/Sao_Paulo'), ((today + time '11:20') AT TIME ZONE 'America/Sao_Paulo') - interval '20 minutes', 2800, 'departed', NULL);
  INSERT INTO train_locomotives (train_id, locomotive_id, sequence) VALUES
   ('c7000000-0000-0000-0000-000000000001', 'c0c00000-0000-0000-0000-000000000001', 1), ('c7000000-0000-0000-0000-000000000001', 'c0c00000-0000-0000-0000-000000000002', 2), ('c7000000-0000-0000-0000-000000000002', 'c0c00000-0000-0000-0000-000000000003', 1), ('c7000000-0000-0000-0000-000000000004', 'c0c00000-0000-0000-0000-000000000001', 1);
  INSERT INTO train_wagons (id, tenant_id, train_id, wagon_id, position, track_id, status) VALUES
   (md5('rail-tw-PQD 701210-2')::uuid, '11111111-1111-1111-1111-111111111111', 'c7000000-0000-0000-0000-000000000001', md5('rail-wg-PQD 701210-2')::uuid, 1, '7a000000-0000-0000-0000-000000000001'::uuid, 'sealed'),
   (md5('rail-tw-PQD 701218-5')::uuid, '11111111-1111-1111-1111-111111111111', 'c7000000-0000-0000-0000-000000000001', md5('rail-wg-PQD 701218-5')::uuid, 2, '7a000000-0000-0000-0000-000000000001'::uuid, 'sealed'),
   (md5('rail-tw-PQD 701233-4')::uuid, '11111111-1111-1111-1111-111111111111', 'c7000000-0000-0000-0000-000000000001', md5('rail-wg-PQD 701233-4')::uuid, 3, '7a000000-0000-0000-0000-000000000001'::uuid, 'loading'),
   (md5('rail-tw-PQD 701241-1')::uuid, '11111111-1111-1111-1111-111111111111', 'c7000000-0000-0000-0000-000000000001', md5('rail-wg-PQD 701241-1')::uuid, 4, '7a000000-0000-0000-0000-000000000001'::uuid, 'empty'),
   (md5('rail-tw-PQD 701256-0')::uuid, '11111111-1111-1111-1111-111111111111', 'c7000000-0000-0000-0000-000000000001', md5('rail-wg-PQD 701256-0')::uuid, 5, '7a000000-0000-0000-0000-000000000001'::uuid, 'damaged'),
   (md5('rail-tw-PQD 701262-7')::uuid, '11111111-1111-1111-1111-111111111111', 'c7000000-0000-0000-0000-000000000001', md5('rail-wg-PQD 701262-7')::uuid, 6, '7a000000-0000-0000-0000-000000000001'::uuid, 'empty'),
   (md5('rail-tw-HFE 640118-3')::uuid, '11111111-1111-1111-1111-111111111111', 'c7000000-0000-0000-0000-000000000001', md5('rail-wg-HFE 640118-3')::uuid, 7, '7a000000-0000-0000-0000-000000000002'::uuid, 'sealed'),
   (md5('rail-tw-HFE 640125-6')::uuid, '11111111-1111-1111-1111-111111111111', 'c7000000-0000-0000-0000-000000000001', md5('rail-wg-HFE 640125-6')::uuid, 8, '7a000000-0000-0000-0000-000000000002'::uuid, 'sealed'),
   (md5('rail-tw-HFE 640131-0')::uuid, '11111111-1111-1111-1111-111111111111', 'c7000000-0000-0000-0000-000000000001', md5('rail-wg-HFE 640131-0')::uuid, 9, '7a000000-0000-0000-0000-000000000002'::uuid, 'loaded'),
   (md5('rail-tw-HFE 640144-2')::uuid, '11111111-1111-1111-1111-111111111111', 'c7000000-0000-0000-0000-000000000001', md5('rail-wg-HFE 640144-2')::uuid, 10, '7a000000-0000-0000-0000-000000000002'::uuid, 'loading'),
   (md5('rail-tw-HFE 640150-7')::uuid, '11111111-1111-1111-1111-111111111111', 'c7000000-0000-0000-0000-000000000001', md5('rail-wg-HFE 640150-7')::uuid, 11, '7a000000-0000-0000-0000-000000000002'::uuid, 'empty'),
   (md5('rail-tw-HFE 640163-9')::uuid, '11111111-1111-1111-1111-111111111111', 'c7000000-0000-0000-0000-000000000001', md5('rail-wg-HFE 640163-9')::uuid, 12, '7a000000-0000-0000-0000-000000000002'::uuid, 'empty'),
   (md5('rail-tw-TCT 820301-5')::uuid, '11111111-1111-1111-1111-111111111111', 'c7000000-0000-0000-0000-000000000002', md5('rail-wg-TCT 820301-5')::uuid, 1, '7a000000-0000-0000-0000-000000000003'::uuid, 'unloaded'),
   (md5('rail-tw-TCT 820312-1')::uuid, '11111111-1111-1111-1111-111111111111', 'c7000000-0000-0000-0000-000000000002', md5('rail-wg-TCT 820312-1')::uuid, 2, '7a000000-0000-0000-0000-000000000003'::uuid, 'unloading'),
   (md5('rail-tw-TCT 820327-8')::uuid, '11111111-1111-1111-1111-111111111111', 'c7000000-0000-0000-0000-000000000002', md5('rail-wg-TCT 820327-8')::uuid, 3, '7a000000-0000-0000-0000-000000000003'::uuid, 'full'),
   (md5('rail-tw-TCT 820335-3')::uuid, '11111111-1111-1111-1111-111111111111', 'c7000000-0000-0000-0000-000000000002', md5('rail-wg-TCT 820335-3')::uuid, 4, '7a000000-0000-0000-0000-000000000003'::uuid, 'full'),
   (md5('rail-tw-TCT 820349-0')::uuid, '11111111-1111-1111-1111-111111111111', 'c7000000-0000-0000-0000-000000000002', md5('rail-wg-TCT 820349-0')::uuid, 5, '7a000000-0000-0000-0000-000000000003'::uuid, 'full'),
   (md5('rail-tw-HFE 640210-0')::uuid, '11111111-1111-1111-1111-111111111111', 'c7000000-0000-0000-0000-000000000004', md5('rail-wg-HFE 640210-0')::uuid, 1, NULL, 'sealed'),
   (md5('rail-tw-HFE 640213-1')::uuid, '11111111-1111-1111-1111-111111111111', 'c7000000-0000-0000-0000-000000000004', md5('rail-wg-HFE 640213-1')::uuid, 2, NULL, 'sealed'),
   (md5('rail-tw-HFE 640216-2')::uuid, '11111111-1111-1111-1111-111111111111', 'c7000000-0000-0000-0000-000000000004', md5('rail-wg-HFE 640216-2')::uuid, 3, NULL, 'sealed'),
   (md5('rail-tw-HFE 640219-3')::uuid, '11111111-1111-1111-1111-111111111111', 'c7000000-0000-0000-0000-000000000004', md5('rail-wg-HFE 640219-3')::uuid, 4, NULL, 'sealed'),
   (md5('rail-tw-HFE 640222-4')::uuid, '11111111-1111-1111-1111-111111111111', 'c7000000-0000-0000-0000-000000000004', md5('rail-wg-HFE 640222-4')::uuid, 5, NULL, 'sealed'),
   (md5('rail-tw-HFE 640225-5')::uuid, '11111111-1111-1111-1111-111111111111', 'c7000000-0000-0000-0000-000000000004', md5('rail-wg-HFE 640225-5')::uuid, 6, NULL, 'sealed'),
   (md5('rail-tw-HFE 640228-6')::uuid, '11111111-1111-1111-1111-111111111111', 'c7000000-0000-0000-0000-000000000004', md5('rail-wg-HFE 640228-6')::uuid, 7, NULL, 'sealed'),
   (md5('rail-tw-HFE 640231-7')::uuid, '11111111-1111-1111-1111-111111111111', 'c7000000-0000-0000-0000-000000000004', md5('rail-wg-HFE 640231-7')::uuid, 8, NULL, 'sealed'),
   (md5('rail-tw-HFE 640234-8')::uuid, '11111111-1111-1111-1111-111111111111', 'c7000000-0000-0000-0000-000000000004', md5('rail-wg-HFE 640234-8')::uuid, 9, NULL, 'sealed'),
   (md5('rail-tw-HFE 640237-9')::uuid, '11111111-1111-1111-1111-111111111111', 'c7000000-0000-0000-0000-000000000004', md5('rail-wg-HFE 640237-9')::uuid, 10, NULL, 'sealed'),
   (md5('rail-tw-HFE 640240-0')::uuid, '11111111-1111-1111-1111-111111111111', 'c7000000-0000-0000-0000-000000000004', md5('rail-wg-HFE 640240-0')::uuid, 11, NULL, 'sealed'),
   (md5('rail-tw-HFE 640243-1')::uuid, '11111111-1111-1111-1111-111111111111', 'c7000000-0000-0000-0000-000000000004', md5('rail-wg-HFE 640243-1')::uuid, 12, NULL, 'sealed'),
   (md5('rail-tw-HFE 640246-2')::uuid, '11111111-1111-1111-1111-111111111111', 'c7000000-0000-0000-0000-000000000004', md5('rail-wg-HFE 640246-2')::uuid, 13, NULL, 'sealed'),
   (md5('rail-tw-HFE 640249-3')::uuid, '11111111-1111-1111-1111-111111111111', 'c7000000-0000-0000-0000-000000000004', md5('rail-wg-HFE 640249-3')::uuid, 14, NULL, 'sealed'),
   (md5('rail-tw-HFE 640252-4')::uuid, '11111111-1111-1111-1111-111111111111', 'c7000000-0000-0000-0000-000000000004', md5('rail-wg-HFE 640252-4')::uuid, 15, NULL, 'sealed'),
   (md5('rail-tw-HFE 640255-5')::uuid, '11111111-1111-1111-1111-111111111111', 'c7000000-0000-0000-0000-000000000004', md5('rail-wg-HFE 640255-5')::uuid, 16, NULL, 'sealed'),
   (md5('rail-tw-HFE 640258-6')::uuid, '11111111-1111-1111-1111-111111111111', 'c7000000-0000-0000-0000-000000000004', md5('rail-wg-HFE 640258-6')::uuid, 17, NULL, 'sealed'),
   (md5('rail-tw-HFE 640261-7')::uuid, '11111111-1111-1111-1111-111111111111', 'c7000000-0000-0000-0000-000000000004', md5('rail-wg-HFE 640261-7')::uuid, 18, NULL, 'sealed'),
   (md5('rail-tw-HFE 640264-8')::uuid, '11111111-1111-1111-1111-111111111111', 'c7000000-0000-0000-0000-000000000004', md5('rail-wg-HFE 640264-8')::uuid, 19, NULL, 'sealed'),
   (md5('rail-tw-HFE 640267-9')::uuid, '11111111-1111-1111-1111-111111111111', 'c7000000-0000-0000-0000-000000000004', md5('rail-wg-HFE 640267-9')::uuid, 20, NULL, 'sealed'),
   (md5('rail-tw-HFE 640270-0')::uuid, '11111111-1111-1111-1111-111111111111', 'c7000000-0000-0000-0000-000000000004', md5('rail-wg-HFE 640270-0')::uuid, 21, NULL, 'sealed'),
   (md5('rail-tw-HFE 640273-1')::uuid, '11111111-1111-1111-1111-111111111111', 'c7000000-0000-0000-0000-000000000004', md5('rail-wg-HFE 640273-1')::uuid, 22, NULL, 'sealed'),
   (md5('rail-tw-HFE 640276-2')::uuid, '11111111-1111-1111-1111-111111111111', 'c7000000-0000-0000-0000-000000000004', md5('rail-wg-HFE 640276-2')::uuid, 23, NULL, 'sealed'),
   (md5('rail-tw-HFE 640279-3')::uuid, '11111111-1111-1111-1111-111111111111', 'c7000000-0000-0000-0000-000000000004', md5('rail-wg-HFE 640279-3')::uuid, 24, NULL, 'sealed');
  UPDATE wagons SET status = 'in_train', current_track_id = CASE number WHEN 'PQD 701210-2' THEN '7a000000-0000-0000-0000-000000000001'::uuid WHEN 'PQD 701218-5' THEN '7a000000-0000-0000-0000-000000000001'::uuid WHEN 'PQD 701233-4' THEN '7a000000-0000-0000-0000-000000000001'::uuid WHEN 'PQD 701241-1' THEN '7a000000-0000-0000-0000-000000000001'::uuid WHEN 'PQD 701256-0' THEN '7a000000-0000-0000-0000-000000000001'::uuid WHEN 'PQD 701262-7' THEN '7a000000-0000-0000-0000-000000000001'::uuid WHEN 'HFE 640118-3' THEN '7a000000-0000-0000-0000-000000000002'::uuid WHEN 'HFE 640125-6' THEN '7a000000-0000-0000-0000-000000000002'::uuid WHEN 'HFE 640131-0' THEN '7a000000-0000-0000-0000-000000000002'::uuid WHEN 'HFE 640144-2' THEN '7a000000-0000-0000-0000-000000000002'::uuid WHEN 'HFE 640150-7' THEN '7a000000-0000-0000-0000-000000000002'::uuid WHEN 'HFE 640163-9' THEN '7a000000-0000-0000-0000-000000000002'::uuid WHEN 'TCT 820301-5' THEN '7a000000-0000-0000-0000-000000000003'::uuid WHEN 'TCT 820312-1' THEN '7a000000-0000-0000-0000-000000000003'::uuid WHEN 'TCT 820327-8' THEN '7a000000-0000-0000-0000-000000000003'::uuid WHEN 'TCT 820335-3' THEN '7a000000-0000-0000-0000-000000000003'::uuid WHEN 'TCT 820349-0' THEN '7a000000-0000-0000-0000-000000000003'::uuid END, current_position = CASE number WHEN 'PQD 701210-2' THEN 1 WHEN 'PQD 701218-5' THEN 2 WHEN 'PQD 701233-4' THEN 3 WHEN 'PQD 701241-1' THEN 4 WHEN 'PQD 701256-0' THEN 5 WHEN 'PQD 701262-7' THEN 6 WHEN 'HFE 640118-3' THEN 1 WHEN 'HFE 640125-6' THEN 2 WHEN 'HFE 640131-0' THEN 3 WHEN 'HFE 640144-2' THEN 4 WHEN 'HFE 640150-7' THEN 5 WHEN 'HFE 640163-9' THEN 6 WHEN 'TCT 820301-5' THEN 1 WHEN 'TCT 820312-1' THEN 2 WHEN 'TCT 820327-8' THEN 3 WHEN 'TCT 820335-3' THEN 4 WHEN 'TCT 820349-0' THEN 5 END
   WHERE number = ANY (ARRAY['PQD 701210-2','PQD 701218-5','PQD 701233-4','PQD 701241-1','PQD 701256-0','PQD 701262-7','HFE 640118-3','HFE 640125-6','HFE 640131-0','HFE 640144-2','HFE 640150-7','HFE 640163-9','TCT 820301-5','TCT 820312-1','TCT 820327-8','TCT 820335-3','TCT 820349-0']);
  UPDATE wagons SET status = 'in_train' WHERE number = ANY (ARRAY['HFE 640210-0','HFE 640213-1','HFE 640216-2','HFE 640219-3','HFE 640222-4','HFE 640225-5','HFE 640228-6','HFE 640231-7','HFE 640234-8','HFE 640237-9','HFE 640240-0','HFE 640243-1','HFE 640246-2','HFE 640249-3','HFE 640252-4','HFE 640255-5','HFE 640258-6','HFE 640261-7','HFE 640264-8','HFE 640267-9','HFE 640270-0','HFE 640273-1','HFE 640276-2','HFE 640279-3']);
  UPDATE wagons SET current_track_id = '7a000000-0000-0000-0000-000000000004'::uuid, current_position = x.p, status = x.s
    FROM (VALUES ('FHD 512077-4', 1, 'available'), ('FHD 512081-9', 2, 'damaged'), ('PQD 701274-3', 3, 'available')) x(n, p, s) WHERE wagons.number = x.n;
  UPDATE wagons SET status = 'damaged' WHERE number = 'PQD 701256-0';
  INSERT INTO damage_reports (tenant_id, entity_type, wagon_id, damage_type, location_on_unit, severity, notes, reported_at) VALUES
   ('11111111-1111-1111-1111-111111111111', 'wagon', md5('rail-wg-PQD 701256-0')::uuid, 'Twistlock quebrado', 'cabeceira B', 'major', 'Pino de travamento quebrado; aguardando inspeção da ferrovia.', ((today + time '13:05') AT TIME ZONE 'America/Sao_Paulo')),
   ('11111111-1111-1111-1111-111111111111', 'wagon', md5('rail-wg-FHD 512081-9')::uuid, 'Porta lateral emperrada', 'lado direito', 'major', 'Aguardando oficina.', now() - interval '2 days');
  INSERT INTO yard_inventory (tenant_id, facility_id, container_number, iso_type, is_full, storage_unit_id, status, gross_weight_kg, planned_train_id, out_train_wagon_id, arrived_at) VALUES
   ('11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'BMOU9341015', '45G1', true, (SELECT id FROM storage_units WHERE facility_id = 'f1111111-0000-0000-0000-000000000001' AND code = 'C-01'), 'import_full', 26200, 'c7000000-0000-0000-0000-000000000001', md5('rail-tw-PQD 701210-2')::uuid, now() - interval '30 hours'),
   ('11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'SEGU9341028', '22G1', true, (SELECT id FROM storage_units WHERE facility_id = 'f1111111-0000-0000-0000-000000000001' AND code = 'C-02'), 'import_full', 22400, 'c7000000-0000-0000-0000-000000000001', md5('rail-tw-PQD 701218-5')::uuid, now() - interval '31 hours'),
   ('11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'FSCU9341033', '22G1', true, (SELECT id FROM storage_units WHERE facility_id = 'f1111111-0000-0000-0000-000000000001' AND code = 'C-03'), 'import_full', 19800, 'c7000000-0000-0000-0000-000000000001', md5('rail-tw-PQD 701218-5')::uuid, now() - interval '32 hours'),
   ('11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'TGHU9341047', '22G1', true, (SELECT id FROM storage_units WHERE facility_id = 'f1111111-0000-0000-0000-000000000001' AND code = 'C-04'), 'import_full', 20500, 'c7000000-0000-0000-0000-000000000001', md5('rail-tw-PQD 701233-4')::uuid, now() - interval '33 hours'),
   ('11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'MSKU9341050', '45G1', true, (SELECT id FROM storage_units WHERE facility_id = 'f1111111-0000-0000-0000-000000000001' AND code = 'C-01'), 'import_full', 27100, 'c7000000-0000-0000-0000-000000000001', NULL, now() - interval '34 hours'),
   ('11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'TGHU9341068', '22G1', true, (SELECT id FROM storage_units WHERE facility_id = 'f1111111-0000-0000-0000-000000000001' AND code = 'C-02'), 'import_full', 21000, 'c7000000-0000-0000-0000-000000000001', NULL, now() - interval '35 hours'),
   ('11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'CAIU9341078', '45G1', true, (SELECT id FROM storage_units WHERE facility_id = 'f1111111-0000-0000-0000-000000000001' AND code = 'C-03'), 'import_full', 25400, 'c7000000-0000-0000-0000-000000000001', NULL, now() - interval '36 hours'),
   ('11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'MRKU9341085', '22G1', true, (SELECT id FROM storage_units WHERE facility_id = 'f1111111-0000-0000-0000-000000000001' AND code = 'C-04'), 'import_full', 18600, 'c7000000-0000-0000-0000-000000000001', NULL, now() - interval '37 hours'),
   ('11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'TCNU9341092', '45G1', true, (SELECT id FROM storage_units WHERE facility_id = 'f1111111-0000-0000-0000-000000000001' AND code = 'C-01'), 'import_full', 28900, 'c7000000-0000-0000-0000-000000000001', NULL, now() - interval '38 hours');
  INSERT INTO wagon_loads (tenant_id, train_wagon_id, load_kind, slot, yard_inventory_id, container_number, iso_type, quantity, uom, weight_kg, equipment_id, direction, status, started_at, finished_at) VALUES
   ('11111111-1111-1111-1111-111111111111', md5('rail-tw-PQD 701210-2')::uuid, 'container', 'A', (SELECT id FROM yard_inventory WHERE container_number = 'BMOU9341015' AND departed_at IS NULL), 'BMOU9341015', '45G1', 2, 'teu', 26200, md5('gr-eq-RS-02')::uuid, 'load', 'done', ((today + time '13:30') AT TIME ZONE 'America/Sao_Paulo'), ((today + time '13:30') AT TIME ZONE 'America/Sao_Paulo')),
   ('11111111-1111-1111-1111-111111111111', md5('rail-tw-PQD 701218-5')::uuid, 'container', 'A', (SELECT id FROM yard_inventory WHERE container_number = 'SEGU9341028' AND departed_at IS NULL), 'SEGU9341028', '22G1', 1, 'teu', 22400, md5('gr-eq-RS-02')::uuid, 'load', 'done', ((today + time '13:30') AT TIME ZONE 'America/Sao_Paulo'), ((today + time '13:30') AT TIME ZONE 'America/Sao_Paulo')),
   ('11111111-1111-1111-1111-111111111111', md5('rail-tw-PQD 701218-5')::uuid, 'container', 'B', (SELECT id FROM yard_inventory WHERE container_number = 'FSCU9341033' AND departed_at IS NULL), 'FSCU9341033', '22G1', 1, 'teu', 19800, md5('gr-eq-RS-02')::uuid, 'load', 'done', ((today + time '13:30') AT TIME ZONE 'America/Sao_Paulo'), ((today + time '13:30') AT TIME ZONE 'America/Sao_Paulo')),
   ('11111111-1111-1111-1111-111111111111', md5('rail-tw-PQD 701233-4')::uuid, 'container', 'A', (SELECT id FROM yard_inventory WHERE container_number = 'TGHU9341047' AND departed_at IS NULL), 'TGHU9341047', '22G1', 1, 'teu', 20500, md5('gr-eq-RS-02')::uuid, 'load', 'done', ((today + time '13:30') AT TIME ZONE 'America/Sao_Paulo'), ((today + time '13:30') AT TIME ZONE 'America/Sao_Paulo'));
  INSERT INTO wagon_loads (tenant_id, train_wagon_id, load_kind, product_id, owner_company_id, quantity, uom, weight_kg, done_qty, equipment_id, direction, status, started_at) VALUES
   ('11111111-1111-1111-1111-111111111111', md5('rail-tw-HFE 640118-3')::uuid, 'dry_bulk', (SELECT id FROM products WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'SOJA'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'Trading Atlântica'), 98, 't', 98000, 0, md5('gr-eq-BR-01')::uuid, 'load', 'done', ((today + time '12:40') AT TIME ZONE 'America/Sao_Paulo')),
   ('11111111-1111-1111-1111-111111111111', md5('rail-tw-HFE 640125-6')::uuid, 'dry_bulk', (SELECT id FROM products WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'SOJA'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'Trading Atlântica'), 99, 't', 99000, 0, md5('gr-eq-BR-01')::uuid, 'load', 'done', ((today + time '12:40') AT TIME ZONE 'America/Sao_Paulo')),
   ('11111111-1111-1111-1111-111111111111', md5('rail-tw-HFE 640131-0')::uuid, 'dry_bulk', (SELECT id FROM products WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'SOJA'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'Trading Atlântica'), 100, 't', 100000, 0, md5('gr-eq-BR-01')::uuid, 'load', 'done', ((today + time '12:40') AT TIME ZONE 'America/Sao_Paulo')),
   ('11111111-1111-1111-1111-111111111111', md5('rail-tw-HFE 640144-2')::uuid, 'dry_bulk', (SELECT id FROM products WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'SOJA'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'Trading Atlântica'), 60, 't', 60000, 0, md5('gr-eq-BR-01')::uuid, 'load', 'in_progress', ((today + time '12:40') AT TIME ZONE 'America/Sao_Paulo')),
   ('11111111-1111-1111-1111-111111111111', md5('rail-tw-TCT 820301-5')::uuid, 'liquid_bulk', (SELECT id FROM products WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'ETANOL_ANI'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'Usina Vale Verde'), 88, 'm3', 69520, 88, md5('gr-eq-BD-1')::uuid, 'unload', 'done', ((today + time '15:30') AT TIME ZONE 'America/Sao_Paulo')),
   ('11111111-1111-1111-1111-111111111111', md5('rail-tw-TCT 820312-1')::uuid, 'liquid_bulk', (SELECT id FROM products WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'ETANOL_ANI'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'Usina Vale Verde'), 88, 'm3', 69520, 47, md5('gr-eq-BD-1')::uuid, 'unload', 'in_progress', ((today + time '15:30') AT TIME ZONE 'America/Sao_Paulo')),
   ('11111111-1111-1111-1111-111111111111', md5('rail-tw-TCT 820327-8')::uuid, 'liquid_bulk', (SELECT id FROM products WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'ETANOL_ANI'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'Usina Vale Verde'), 88, 'm3', 69520, 0, NULL, 'unload', 'planned', NULL),
   ('11111111-1111-1111-1111-111111111111', md5('rail-tw-TCT 820335-3')::uuid, 'liquid_bulk', (SELECT id FROM products WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'ETANOL_ANI'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'Usina Vale Verde'), 87, 'm3', 68730, 0, NULL, 'unload', 'planned', NULL),
   ('11111111-1111-1111-1111-111111111111', md5('rail-tw-TCT 820349-0')::uuid, 'liquid_bulk', (SELECT id FROM products WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'ETANOL_ANI'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'Usina Vale Verde'), 88, 'm3', 69520, 0, NULL, 'unload', 'planned', NULL),
   ('11111111-1111-1111-1111-111111111111', md5('rail-tw-HFE 640210-0')::uuid, 'dry_bulk', (SELECT id FROM products WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'SOJA'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'Trading Atlântica'), 85, 't', 85000, 0, md5('gr-eq-BR-01')::uuid, 'load', 'done', ((today + time '08:00') AT TIME ZONE 'America/Sao_Paulo')),
   ('11111111-1111-1111-1111-111111111111', md5('rail-tw-HFE 640213-1')::uuid, 'dry_bulk', (SELECT id FROM products WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'SOJA'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'Trading Atlântica'), 85, 't', 85000, 0, md5('gr-eq-BR-01')::uuid, 'load', 'done', ((today + time '08:00') AT TIME ZONE 'America/Sao_Paulo')),
   ('11111111-1111-1111-1111-111111111111', md5('rail-tw-HFE 640216-2')::uuid, 'dry_bulk', (SELECT id FROM products WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'SOJA'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'Trading Atlântica'), 85, 't', 85000, 0, md5('gr-eq-BR-01')::uuid, 'load', 'done', ((today + time '08:00') AT TIME ZONE 'America/Sao_Paulo')),
   ('11111111-1111-1111-1111-111111111111', md5('rail-tw-HFE 640219-3')::uuid, 'dry_bulk', (SELECT id FROM products WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'SOJA'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'Trading Atlântica'), 85, 't', 85000, 0, md5('gr-eq-BR-01')::uuid, 'load', 'done', ((today + time '08:00') AT TIME ZONE 'America/Sao_Paulo')),
   ('11111111-1111-1111-1111-111111111111', md5('rail-tw-HFE 640222-4')::uuid, 'dry_bulk', (SELECT id FROM products WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'SOJA'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'Trading Atlântica'), 85, 't', 85000, 0, md5('gr-eq-BR-01')::uuid, 'load', 'done', ((today + time '08:00') AT TIME ZONE 'America/Sao_Paulo')),
   ('11111111-1111-1111-1111-111111111111', md5('rail-tw-HFE 640225-5')::uuid, 'dry_bulk', (SELECT id FROM products WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'SOJA'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'Trading Atlântica'), 85, 't', 85000, 0, md5('gr-eq-BR-01')::uuid, 'load', 'done', ((today + time '08:00') AT TIME ZONE 'America/Sao_Paulo')),
   ('11111111-1111-1111-1111-111111111111', md5('rail-tw-HFE 640228-6')::uuid, 'dry_bulk', (SELECT id FROM products WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'SOJA'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'Trading Atlântica'), 85, 't', 85000, 0, md5('gr-eq-BR-01')::uuid, 'load', 'done', ((today + time '08:00') AT TIME ZONE 'America/Sao_Paulo')),
   ('11111111-1111-1111-1111-111111111111', md5('rail-tw-HFE 640231-7')::uuid, 'dry_bulk', (SELECT id FROM products WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'SOJA'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'Trading Atlântica'), 85, 't', 85000, 0, md5('gr-eq-BR-01')::uuid, 'load', 'done', ((today + time '08:00') AT TIME ZONE 'America/Sao_Paulo')),
   ('11111111-1111-1111-1111-111111111111', md5('rail-tw-HFE 640234-8')::uuid, 'dry_bulk', (SELECT id FROM products WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'SOJA'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'Trading Atlântica'), 85, 't', 85000, 0, md5('gr-eq-BR-01')::uuid, 'load', 'done', ((today + time '08:00') AT TIME ZONE 'America/Sao_Paulo')),
   ('11111111-1111-1111-1111-111111111111', md5('rail-tw-HFE 640237-9')::uuid, 'dry_bulk', (SELECT id FROM products WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'SOJA'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'Trading Atlântica'), 85, 't', 85000, 0, md5('gr-eq-BR-01')::uuid, 'load', 'done', ((today + time '08:00') AT TIME ZONE 'America/Sao_Paulo')),
   ('11111111-1111-1111-1111-111111111111', md5('rail-tw-HFE 640240-0')::uuid, 'dry_bulk', (SELECT id FROM products WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'SOJA'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'Trading Atlântica'), 85, 't', 85000, 0, md5('gr-eq-BR-01')::uuid, 'load', 'done', ((today + time '08:00') AT TIME ZONE 'America/Sao_Paulo')),
   ('11111111-1111-1111-1111-111111111111', md5('rail-tw-HFE 640243-1')::uuid, 'dry_bulk', (SELECT id FROM products WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'SOJA'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'Trading Atlântica'), 85, 't', 85000, 0, md5('gr-eq-BR-01')::uuid, 'load', 'done', ((today + time '08:00') AT TIME ZONE 'America/Sao_Paulo')),
   ('11111111-1111-1111-1111-111111111111', md5('rail-tw-HFE 640246-2')::uuid, 'dry_bulk', (SELECT id FROM products WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'SOJA'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'Trading Atlântica'), 85, 't', 85000, 0, md5('gr-eq-BR-01')::uuid, 'load', 'done', ((today + time '08:00') AT TIME ZONE 'America/Sao_Paulo')),
   ('11111111-1111-1111-1111-111111111111', md5('rail-tw-HFE 640249-3')::uuid, 'dry_bulk', (SELECT id FROM products WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'SOJA'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'Trading Atlântica'), 85, 't', 85000, 0, md5('gr-eq-BR-01')::uuid, 'load', 'done', ((today + time '08:00') AT TIME ZONE 'America/Sao_Paulo')),
   ('11111111-1111-1111-1111-111111111111', md5('rail-tw-HFE 640252-4')::uuid, 'dry_bulk', (SELECT id FROM products WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'SOJA'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'Trading Atlântica'), 85, 't', 85000, 0, md5('gr-eq-BR-01')::uuid, 'load', 'done', ((today + time '08:00') AT TIME ZONE 'America/Sao_Paulo')),
   ('11111111-1111-1111-1111-111111111111', md5('rail-tw-HFE 640255-5')::uuid, 'dry_bulk', (SELECT id FROM products WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'SOJA'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'Trading Atlântica'), 85, 't', 85000, 0, md5('gr-eq-BR-01')::uuid, 'load', 'done', ((today + time '08:00') AT TIME ZONE 'America/Sao_Paulo')),
   ('11111111-1111-1111-1111-111111111111', md5('rail-tw-HFE 640258-6')::uuid, 'dry_bulk', (SELECT id FROM products WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'SOJA'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'Trading Atlântica'), 85, 't', 85000, 0, md5('gr-eq-BR-01')::uuid, 'load', 'done', ((today + time '08:00') AT TIME ZONE 'America/Sao_Paulo')),
   ('11111111-1111-1111-1111-111111111111', md5('rail-tw-HFE 640261-7')::uuid, 'dry_bulk', (SELECT id FROM products WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'SOJA'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'Trading Atlântica'), 85, 't', 85000, 0, md5('gr-eq-BR-01')::uuid, 'load', 'done', ((today + time '08:00') AT TIME ZONE 'America/Sao_Paulo')),
   ('11111111-1111-1111-1111-111111111111', md5('rail-tw-HFE 640264-8')::uuid, 'dry_bulk', (SELECT id FROM products WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'SOJA'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'Trading Atlântica'), 85, 't', 85000, 0, md5('gr-eq-BR-01')::uuid, 'load', 'done', ((today + time '08:00') AT TIME ZONE 'America/Sao_Paulo')),
   ('11111111-1111-1111-1111-111111111111', md5('rail-tw-HFE 640267-9')::uuid, 'dry_bulk', (SELECT id FROM products WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'SOJA'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'Trading Atlântica'), 85, 't', 85000, 0, md5('gr-eq-BR-01')::uuid, 'load', 'done', ((today + time '08:00') AT TIME ZONE 'America/Sao_Paulo')),
   ('11111111-1111-1111-1111-111111111111', md5('rail-tw-HFE 640270-0')::uuid, 'dry_bulk', (SELECT id FROM products WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'SOJA'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'Trading Atlântica'), 85, 't', 85000, 0, md5('gr-eq-BR-01')::uuid, 'load', 'done', ((today + time '08:00') AT TIME ZONE 'America/Sao_Paulo')),
   ('11111111-1111-1111-1111-111111111111', md5('rail-tw-HFE 640273-1')::uuid, 'dry_bulk', (SELECT id FROM products WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'SOJA'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'Trading Atlântica'), 85, 't', 85000, 0, md5('gr-eq-BR-01')::uuid, 'load', 'done', ((today + time '08:00') AT TIME ZONE 'America/Sao_Paulo')),
   ('11111111-1111-1111-1111-111111111111', md5('rail-tw-HFE 640276-2')::uuid, 'dry_bulk', (SELECT id FROM products WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'SOJA'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'Trading Atlântica'), 85, 't', 85000, 0, md5('gr-eq-BR-01')::uuid, 'load', 'done', ((today + time '08:00') AT TIME ZONE 'America/Sao_Paulo')),
   ('11111111-1111-1111-1111-111111111111', md5('rail-tw-HFE 640279-3')::uuid, 'dry_bulk', (SELECT id FROM products WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'SOJA'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'Trading Atlântica'), 85, 't', 85000, 0, md5('gr-eq-BR-01')::uuid, 'load', 'done', ((today + time '08:00') AT TIME ZONE 'America/Sao_Paulo'));
  INSERT INTO wagon_seals (tenant_id, train_wagon_id, seal_number, applied_at) VALUES
   ('11111111-1111-1111-1111-111111111111', md5('rail-tw-PQD 701210-2')::uuid, 'SL900112', ((today + time '10:30') AT TIME ZONE 'America/Sao_Paulo')),
   ('11111111-1111-1111-1111-111111111111', md5('rail-tw-PQD 701218-5')::uuid, 'SL900131', ((today + time '10:30') AT TIME ZONE 'America/Sao_Paulo')),
   ('11111111-1111-1111-1111-111111111111', md5('rail-tw-PQD 701218-5')::uuid, 'SL900132', ((today + time '10:30') AT TIME ZONE 'America/Sao_Paulo')),
   ('11111111-1111-1111-1111-111111111111', md5('rail-tw-HFE 640118-3')::uuid, 'GR2201', ((today + time '10:30') AT TIME ZONE 'America/Sao_Paulo')),
   ('11111111-1111-1111-1111-111111111111', md5('rail-tw-HFE 640118-3')::uuid, 'GR2202', ((today + time '10:30') AT TIME ZONE 'America/Sao_Paulo')),
   ('11111111-1111-1111-1111-111111111111', md5('rail-tw-HFE 640125-6')::uuid, 'GR2203', ((today + time '10:30') AT TIME ZONE 'America/Sao_Paulo')),
   ('11111111-1111-1111-1111-111111111111', md5('rail-tw-HFE 640125-6')::uuid, 'GR2204', ((today + time '10:30') AT TIME ZONE 'America/Sao_Paulo')),
   ('11111111-1111-1111-1111-111111111111', md5('rail-tw-HFE 640210-0')::uuid, 'GR1900', ((today + time '10:30') AT TIME ZONE 'America/Sao_Paulo')),
   ('11111111-1111-1111-1111-111111111111', md5('rail-tw-HFE 640213-1')::uuid, 'GR1901', ((today + time '10:30') AT TIME ZONE 'America/Sao_Paulo')),
   ('11111111-1111-1111-1111-111111111111', md5('rail-tw-HFE 640216-2')::uuid, 'GR1902', ((today + time '10:30') AT TIME ZONE 'America/Sao_Paulo')),
   ('11111111-1111-1111-1111-111111111111', md5('rail-tw-HFE 640219-3')::uuid, 'GR1903', ((today + time '10:30') AT TIME ZONE 'America/Sao_Paulo')),
   ('11111111-1111-1111-1111-111111111111', md5('rail-tw-HFE 640222-4')::uuid, 'GR1904', ((today + time '10:30') AT TIME ZONE 'America/Sao_Paulo')),
   ('11111111-1111-1111-1111-111111111111', md5('rail-tw-HFE 640225-5')::uuid, 'GR1905', ((today + time '10:30') AT TIME ZONE 'America/Sao_Paulo')),
   ('11111111-1111-1111-1111-111111111111', md5('rail-tw-HFE 640228-6')::uuid, 'GR1906', ((today + time '10:30') AT TIME ZONE 'America/Sao_Paulo')),
   ('11111111-1111-1111-1111-111111111111', md5('rail-tw-HFE 640231-7')::uuid, 'GR1907', ((today + time '10:30') AT TIME ZONE 'America/Sao_Paulo')),
   ('11111111-1111-1111-1111-111111111111', md5('rail-tw-HFE 640234-8')::uuid, 'GR1908', ((today + time '10:30') AT TIME ZONE 'America/Sao_Paulo')),
   ('11111111-1111-1111-1111-111111111111', md5('rail-tw-HFE 640237-9')::uuid, 'GR1909', ((today + time '10:30') AT TIME ZONE 'America/Sao_Paulo')),
   ('11111111-1111-1111-1111-111111111111', md5('rail-tw-HFE 640240-0')::uuid, 'GR1910', ((today + time '10:30') AT TIME ZONE 'America/Sao_Paulo')),
   ('11111111-1111-1111-1111-111111111111', md5('rail-tw-HFE 640243-1')::uuid, 'GR1911', ((today + time '10:30') AT TIME ZONE 'America/Sao_Paulo')),
   ('11111111-1111-1111-1111-111111111111', md5('rail-tw-HFE 640246-2')::uuid, 'GR1912', ((today + time '10:30') AT TIME ZONE 'America/Sao_Paulo')),
   ('11111111-1111-1111-1111-111111111111', md5('rail-tw-HFE 640249-3')::uuid, 'GR1913', ((today + time '10:30') AT TIME ZONE 'America/Sao_Paulo')),
   ('11111111-1111-1111-1111-111111111111', md5('rail-tw-HFE 640252-4')::uuid, 'GR1914', ((today + time '10:30') AT TIME ZONE 'America/Sao_Paulo')),
   ('11111111-1111-1111-1111-111111111111', md5('rail-tw-HFE 640255-5')::uuid, 'GR1915', ((today + time '10:30') AT TIME ZONE 'America/Sao_Paulo')),
   ('11111111-1111-1111-1111-111111111111', md5('rail-tw-HFE 640258-6')::uuid, 'GR1916', ((today + time '10:30') AT TIME ZONE 'America/Sao_Paulo')),
   ('11111111-1111-1111-1111-111111111111', md5('rail-tw-HFE 640261-7')::uuid, 'GR1917', ((today + time '10:30') AT TIME ZONE 'America/Sao_Paulo')),
   ('11111111-1111-1111-1111-111111111111', md5('rail-tw-HFE 640264-8')::uuid, 'GR1918', ((today + time '10:30') AT TIME ZONE 'America/Sao_Paulo')),
   ('11111111-1111-1111-1111-111111111111', md5('rail-tw-HFE 640267-9')::uuid, 'GR1919', ((today + time '10:30') AT TIME ZONE 'America/Sao_Paulo')),
   ('11111111-1111-1111-1111-111111111111', md5('rail-tw-HFE 640270-0')::uuid, 'GR1920', ((today + time '10:30') AT TIME ZONE 'America/Sao_Paulo')),
   ('11111111-1111-1111-1111-111111111111', md5('rail-tw-HFE 640273-1')::uuid, 'GR1921', ((today + time '10:30') AT TIME ZONE 'America/Sao_Paulo')),
   ('11111111-1111-1111-1111-111111111111', md5('rail-tw-HFE 640276-2')::uuid, 'GR1922', ((today + time '10:30') AT TIME ZONE 'America/Sao_Paulo')),
   ('11111111-1111-1111-1111-111111111111', md5('rail-tw-HFE 640279-3')::uuid, 'GR1923', ((today + time '10:30') AT TIME ZONE 'America/Sao_Paulo'));
  INSERT INTO rail_documents (tenant_id, train_id, doc_type, status) VALUES ('11111111-1111-1111-1111-111111111111', 'c7000000-0000-0000-0000-000000000004', 'MDFE', 'draft');
  INSERT INTO stock_movements (tenant_id, facility_id, storage_unit_id, product_id, owner_company_id, movement_type, quantity, uom, quantity_20c, equipment_id, train_wagon_id, notes, occurred_at) VALUES
   ('11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', md5('liq-tank-TQ-05')::uuid, (SELECT id FROM products WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'ETANOL_ANI'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'Usina Vale Verde'), 'receipt', 88, 'm3', 88, md5('gr-eq-BD-1')::uuid, md5('rail-tw-TCT 820301-5')::uuid, 'seed-rail TRM-4533', ((today + time '15:40') AT TIME ZONE 'America/Sao_Paulo')),
   ('11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', md5('liq-tank-TQ-05')::uuid, (SELECT id FROM products WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND code = 'ETANOL_ANI'), (SELECT id FROM companies WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND trade_name = 'Usina Vale Verde'), 'receipt', 47, 'm3', 47, md5('gr-eq-BD-1')::uuid, md5('rail-tw-TCT 820312-1')::uuid, 'seed-rail TRM-4533', ((today + time '16:10') AT TIME ZONE 'America/Sao_Paulo'));
END $gr$;

UPDATE document_sequences SET next_value = GREATEST(next_value, 200)
 WHERE facility_id = 'f1111111-0000-0000-0000-000000000001' AND doc_type = 'drybulk_op';

-- ---------------------------------------------------------------------
-- Portal da transportadora: usuário da Rodolog Sul e alguns cadastros com pendências
--   transportadora@docka.dev  Rodolog Sul · STS01 (vê só a própria empresa)
-- ---------------------------------------------------------------------
INSERT INTO users (id, tenant_id, company_id, user_type, name, email, status, locale, password_hash, password_changed_at)
SELECT 'eeeeeeee-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', c.id, 'carrier', 'Paula Rocha (Rodolog Sul)', 'transportadora@docka.dev', 'active', 'pt-BR',
       '$argon2id$v=19$m=65536,t=3,p=4$Tb66EHlwNwTp461NIFScWw$b4/UAfCIjur7+ZgHO+Q3PjVypGEANxM3VNArKP55YIQ', now()
  FROM companies c WHERE c.tenant_id = '11111111-1111-1111-1111-111111111111' AND c.cnpj = '45120378000167'
ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email, password_hash = EXCLUDED.password_hash, company_id = EXCLUDED.company_id,
                               user_type = 'carrier', status = 'active', failed_attempts = 0, locked_until = NULL;
INSERT INTO user_roles (user_id, role_id, facility_id)
SELECT 'eeeeeeee-0000-0000-0000-000000000001', r.id, 'f1111111-0000-0000-0000-000000000001'
  FROM roles r WHERE r.tenant_id IS NULL AND r.code = 'carrier_admin'
   AND NOT EXISTS (SELECT 1 FROM user_roles ur WHERE ur.user_id = 'eeeeeeee-0000-0000-0000-000000000001' AND ur.role_id = r.id);

-- dois motoristas da Rodolog: um aguardando aprovação do terminal, outro com a CNH vencendo
INSERT INTO drivers (id, tenant_id, full_name, nationality, cpf, id_document_type, id_document_number, id_document_country,
                     phone, cnh_number, cnh_category, cnh_expires_on, license_country, identity_status, status, approved_at, locale)
VALUES
 ('d0000000-0000-0000-0000-000000000021', '11111111-1111-1111-1111-111111111111', 'Diego Martins',  'BR', '01682777600', 'CPF', '01682777600', 'BR', '(13) 99721-4410', '00546554880', 'E', current_date + 900, 'BR', 'pending',  'active', NULL,  'pt-BR'),
 ('d0000000-0000-0000-0000-000000000022', '11111111-1111-1111-1111-111111111111', 'Renato Alves',   'BR', '02065854464', 'CPF', '02065854464', 'BR', '(13) 99722-5520', '01031469504', 'E', current_date + 18,  'BR', 'verified', 'active', now(), 'pt-BR')
ON CONFLICT (id) DO NOTHING;
INSERT INTO driver_companies (driver_id, company_id)
SELECT d.id, c.id FROM drivers d, companies c
 WHERE d.id IN ('d0000000-0000-0000-0000-000000000021', 'd0000000-0000-0000-0000-000000000022')
   AND c.tenant_id = '11111111-1111-1111-1111-111111111111' AND c.cnpj = '45120378000167'
ON CONFLICT DO NOTHING;

-- um cavalo da Rodolog com o CRLV vencendo
INSERT INTO vehicles (id, tenant_id, company_id, plate, vehicle_type, status)
SELECT 'e0000000-0000-0000-0000-000000000021', '11111111-1111-1111-1111-111111111111', c.id, 'RDL3F21', 'tractor', 'active'
  FROM companies c WHERE c.tenant_id = '11111111-1111-1111-1111-111111111111' AND c.cnpj = '45120378000167'
ON CONFLICT (id) DO NOTHING;
INSERT INTO vehicle_certificates (id, tenant_id, vehicle_id, trailer_id, cert_type, number, valid_until) VALUES
 ('ec000000-0000-0000-0000-000000000021', '11111111-1111-1111-1111-111111111111', 'e0000000-0000-0000-0000-000000000021', NULL, 'CRLV', '2026/771203', current_date + 12)
ON CONFLICT (id) DO NOTHING;

-- ---------------------------------------------------------------------
-- Histórico do gate para os relatórios: 30 dias anteriores ao dia em que o seed rodou
-- (agendamentos com referência AH-AAMMDD…, visitas concluídas, no-shows, cancelamentos e recusas)
-- ---------------------------------------------------------------------
INSERT INTO time_slots (tenant_id, facility_id, area_id, operation_type_id, template_id, period, capacity, priority_reserved)
SELECT w.tenant_id, 'f1111111-0000-0000-0000-000000000001', w.area_id, w.operation_type_id, w.template_id, tstzrange(w.starts_at, w.ends_at), w.capacity, w.priority_reserved
  FROM wanted_time_slots('f1111111-0000-0000-0000-000000000001', current_date - 30, current_date - 1) w
ON CONFLICT (facility_id, operation_type_id, starts_at) DO NOTHING;

WITH pool AS (
    SELECT (SELECT array_agg(id ORDER BY legal_name) FROM companies
             WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND company_type = 'trucking' AND status = 'active') AS carriers
), s AS (
    SELECT t.id, t.tenant_id, t.facility_id, t.starts_at, o.code, t.capacity - t.booked AS cap,
           extract(hour FROM t.starts_at AT TIME ZONE 'America/Sao_Paulo')::int AS h,
           ((extract(hour FROM t.starts_at AT TIME ZONE 'America/Sao_Paulo')::int * 37 + ascii(o.code) * 13
             + extract(doy FROM t.starts_at)::int * 17) % 23) / 23.0 AS seed
      FROM time_slots t JOIN operation_types o ON o.id = t.operation_type_id
     WHERE t.facility_id = 'f1111111-0000-0000-0000-000000000001'
       AND t.starts_at >= (current_date - 30)::timestamp AT TIME ZONE 'America/Sao_Paulo'
       AND t.starts_at <  current_date::timestamp AT TIME ZONE 'America/Sao_Paulo'
       -- dias em que o seed já rodou (agendamentos AG-…) ficam como estão
       AND NOT EXISTS (SELECT 1 FROM appointments x WHERE x.slot_id = t.id AND x.reference NOT LIKE 'AH-%')
       AND t.capacity > t.booked
), n AS (
    SELECT s.*, LEAST(cap, GREATEST(0, round(cap * (CASE WHEN h BETWEEN 8 AND 11 OR h BETWEEN 14 AND 17 THEN 0.55
                                                         WHEN h < 7 OR h > 19 THEN 0.15 ELSE 0.35 END + seed * 0.3))))::int AS qty
      FROM s
)
INSERT INTO appointments (tenant_id, facility_id, slot_id, reference, company_id, driver_id, vehicle_id, is_priority, status, eta, created_via,
                          cancel_reason, cancelled_at, no_show_at, created_at)
SELECT n.tenant_id, n.facility_id, n.id,
       'AH-' || to_char(n.starts_at AT TIME ZONE 'America/Sao_Paulo', 'YYMMDDHH24') || left(n.code, 1) || substr(n.code, strpos(n.code, '_') + 1, 1) || lpad(g::text, 2, '0'),
       k.company_id,
       (SELECT dc.driver_id FROM driver_companies dc JOIN drivers dr ON dr.id = dc.driver_id AND dr.status = 'active'
         WHERE dc.company_id = k.company_id ORDER BY dc.driver_id
        OFFSET g % GREATEST(1, (SELECT count(*) FROM driver_companies x WHERE x.company_id = k.company_id)) LIMIT 1),
       (SELECT ve.id FROM vehicles ve WHERE ve.company_id = k.company_id AND ve.status = 'active' ORDER BY ve.plate LIMIT 1),
       false,
       CASE WHEN r.v < 50 THEN 'cancelled' WHEN r.v < 65 + k.ci * 12 THEN 'no_show' WHEN r.v >= 990 THEN 'rejected' ELSE 'completed' END,
       n.starts_at + make_interval(mins => (g * 7) % 50), 'web',
       CASE WHEN r.v < 50 THEN 'Cancelado pela transportadora' END,
       CASE WHEN r.v < 50 THEN n.starts_at - interval '5 hours' END,
       CASE WHEN r.v >= 50 AND r.v < 65 + k.ci * 12 THEN upper((SELECT period FROM time_slots WHERE id = n.id)) + interval '30 minutes' END,
       n.starts_at - interval '1 day'
  FROM n CROSS JOIN pool p CROSS JOIN generate_series(1, n.qty) g
 CROSS JOIN LATERAL (SELECT 1 + (g + n.h) % cardinality(p.carriers) AS ci) c0
 CROSS JOIN LATERAL (SELECT p.carriers[c0.ci] AS company_id, c0.ci) k
 CROSS JOIN LATERAL (SELECT abs(hashtext(n.id::text || g::text)) % 1000 AS v) r
ON CONFLICT DO NOTHING;

INSERT INTO truck_visits (tenant_id, facility_id, appointment_id, company_id, driver_id, vehicle_plate, arrival_method,
                          pre_gate_at, gate_in_at, gate_out_at, gate_in_lane_id, gate_out_lane_id, status, reject_reason, created_at, updated_at)
SELECT a.tenant_id, a.facility_id, a.id, a.company_id, a.driver_id, ve.plate, (ARRAY['qr_scan', 'ocr', 'geofence', 'qr_scan'])[1 + x.h % 4],
       x.pre,
       CASE WHEN a.status = 'completed' THEN x.pre + make_interval(mins => 3 + x.h % 14) END,
       CASE WHEN a.status = 'completed' THEN x.pre + make_interval(mins => 3 + x.h % 14 + 22 + (x.h / 7) % 58) END,
       'a0000000-0000-0000-0000-000000000001'::uuid,
       CASE WHEN a.status = 'completed' THEN 'a0000000-0000-0000-0000-000000000002'::uuid END,
       a.status, CASE WHEN a.status = 'rejected' THEN 'Documento do motorista vencido' END, x.pre,
       x.pre + make_interval(mins => 3 + x.h % 14 + 22 + (x.h / 7) % 58)
  FROM appointments a
  JOIN time_slots s ON s.id = a.slot_id
  LEFT JOIN vehicles ve ON ve.id = a.vehicle_id
  CROSS JOIN LATERAL (SELECT abs(hashtext(a.reference)) AS h) hh
  -- uns 8% chegam depois do fim da janela
  CROSS JOIN LATERAL (SELECT hh.h, s.starts_at - interval '15 minutes' + make_interval(mins => CASE WHEN hh.h % 12 = 0 THEN 80 + hh.h % 40 ELSE hh.h % 60 END) AS pre) x
 WHERE a.reference LIKE 'AH-%' AND a.status IN ('completed', 'rejected')
   AND NOT EXISTS (SELECT 1 FROM truck_visits v WHERE v.appointment_id = a.id);

UPDATE appointments a SET arrived_at = v.pre_gate_at, completed_at = v.gate_out_at
  FROM truck_visits v WHERE v.appointment_id = a.id AND a.reference LIKE 'AH-%' AND a.arrived_at IS NULL;

-- ---------------------------------------------------------------------
-- Avisos de exemplo (sininho e caixa de saída). Recriados a cada execução.
--   transportadora@docka.dev: agendamento confirmado (lido), remarcado e aviso de janela
--   ana@docka.dev: motorista da Rodolog aguardando aprovação
-- A API monta o texto e, conforme as preferências, gera os e-mails (sem SMTP ficam na caixa de saída).
-- ---------------------------------------------------------------------
DELETE FROM notifications WHERE payload->>'seed' = 'demo';

WITH a AS (
  SELECT a.id, a.tenant_id, a.reference, f.name AS terminal, s.id AS slot_id,
         to_char(lower(s.period) AT TIME ZONE f.timezone, 'DD/MM HH24:MI') || '–' || to_char(upper(s.period) AT TIME ZONE f.timezone, 'HH24:MI') AS janela,
         row_number() OVER (ORDER BY s.starts_at, a.reference) AS rn
    FROM appointments a
    JOIN time_slots s ON s.id = a.slot_id
    JOIN facilities f ON f.id = a.facility_id
    JOIN companies c ON c.id = a.company_id AND c.tenant_id = a.tenant_id
   WHERE a.tenant_id = '11111111-1111-1111-1111-111111111111' AND c.cnpj = '45120378000167'
     AND a.status = 'confirmed' AND s.starts_at > now()
)
INSERT INTO notifications (tenant_id, user_id, channel, template_code, payload, locale, created_at, read_at)
SELECT a.tenant_id, 'eeeeeeee-0000-0000-0000-000000000001', 'in_app', x.code,
       jsonb_build_object('seed', 'demo', 'ref', a.reference, 'appointmentId', a.id, 'terminal', a.terminal, 'janela', a.janela, 'slotId', a.slot_id)
         || CASE WHEN x.code = 'slot_notice' THEN jsonb_build_object('mensagem', 'Manutenção no portêiner 3: pode haver atraso de até 30 minutos.') ELSE '{}' END,
       'pt-BR', now() - x.ago, CASE WHEN x.read THEN now() - x.ago + interval '10 minutes' END
  FROM a JOIN (VALUES (1, 'appointment_confirmed', interval '5 hours', true),
                      (2, 'appointment_rescheduled', interval '90 minutes', false),
                      (3, 'slot_notice', interval '20 minutes', false)) AS x(rn, code, ago, read) ON x.rn = a.rn;

INSERT INTO notifications (tenant_id, user_id, channel, template_code, payload, locale, created_at)
SELECT u.tenant_id, u.id, 'in_app', 'driver_pending',
       jsonb_build_object('seed', 'demo', 'motorista', d.full_name, 'empresa', 'Rodolog Sul', 'driverId', d.id), u.locale, now() - interval '40 minutes'
  FROM users u, drivers d
 WHERE u.email = 'ana@docka.dev' AND u.tenant_id = '11111111-1111-1111-1111-111111111111'
   AND d.id = 'd0000000-0000-0000-0000-000000000021' AND d.identity_status = 'pending';

-- ---------------------------------------------------------------------
-- App do motorista: Rafael Souza (Rodolog Sul), CPF 742.951.368-91, celular (13) 99744-2026
--   Entra em /motorista com o CPF e o código de 6 dígitos (sem SMS, o código fica na Caixa de saída;
--   com DRIVER_CODE_ON_SCREEN=true aparece na própria tela). Recebe 3 viagens: a próxima de hoje,
--   uma mais tarde e uma amanhã. O STS01 ganha coordenadas e uma cerca do pré-gate (800 m).
-- ---------------------------------------------------------------------
UPDATE facilities SET latitude = -23.930500, longitude = -46.316400,
       address = COALESCE(address, 'Av. Eng. Augusto Barata, s/n – Alemoa, Santos – SP')
 WHERE id = 'f1111111-0000-0000-0000-000000000001' AND latitude IS NULL;
INSERT INTO geofences (id, tenant_id, facility_id, name, purpose, center_lat, center_lon, radius_m)
VALUES ('9e000000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001',
        'Pré-gate STS01', 'pre_gate', -23.930500, -46.316400, 800)
ON CONFLICT (id) DO NOTHING;

INSERT INTO drivers (id, tenant_id, full_name, nationality, cpf, id_document_type, id_document_number, id_document_country,
                     phone, cnh_number, cnh_category, cnh_expires_on, license_country, identity_status, status, approved_at, locale)
VALUES ('d0000000-0000-0000-0000-000000000031', '11111111-1111-1111-1111-111111111111', 'Rafael Souza', 'BR', '74295136891', 'CPF', '74295136891', 'BR',
        '(13) 99744-2026', '04236781350', 'E', current_date + 700, 'BR', 'verified', 'active', now(), 'pt-BR')
ON CONFLICT (id) DO UPDATE SET status = 'active', identity_status = 'verified', cnh_expires_on = GREATEST(drivers.cnh_expires_on, current_date + 365);
INSERT INTO driver_companies (driver_id, company_id)
SELECT 'd0000000-0000-0000-0000-000000000031', c.id FROM companies c
 WHERE c.tenant_id = '11111111-1111-1111-1111-111111111111' AND c.cnpj = '45120378000167'
ON CONFLICT DO NOTHING;

-- as viagens dele: só se ainda não tem nenhuma por acontecer (o seed roda todo dia)
DO $mot$
DECLARE v_rafael uuid := 'd0000000-0000-0000-0000-000000000031';
BEGIN
  IF EXISTS (SELECT 1 FROM appointments a JOIN time_slots s ON s.id = a.slot_id
              WHERE a.driver_id = v_rafael AND upper(s.period) > now() AND a.status IN ('confirmed', 'en_route', 'arrived', 'in_process')) THEN
    RETURN;
  END IF;
  WITH cand AS (
    SELECT a.id, s.starts_at,
           row_number() OVER (PARTITION BY CASE WHEN s.starts_at < now() + interval '150 minutes' THEN 1
                                                WHEN (s.starts_at AT TIME ZONE 'America/Sao_Paulo')::date = (now() AT TIME ZONE 'America/Sao_Paulo')::date THEN 2
                                                ELSE 3 END
                              ORDER BY s.starts_at, a.reference) AS rn,
           CASE WHEN s.starts_at < now() + interval '150 minutes' THEN 1
                WHEN (s.starts_at AT TIME ZONE 'America/Sao_Paulo')::date = (now() AT TIME ZONE 'America/Sao_Paulo')::date THEN 2
                ELSE 3 END AS grp
      FROM appointments a
      JOIN time_slots s ON s.id = a.slot_id
      JOIN companies c ON c.id = a.company_id AND c.cnpj = '45120378000167'
     WHERE a.tenant_id = '11111111-1111-1111-1111-111111111111' AND a.facility_id = 'f1111111-0000-0000-0000-000000000001'
       AND a.status = 'confirmed' AND s.starts_at > now() + interval '20 minutes' AND s.starts_at < now() + interval '2 days'
       AND NOT EXISTS (SELECT 1 FROM truck_visits v WHERE v.appointment_id = a.id)
       AND NOT EXISTS (SELECT 1 FROM appointment_items i JOIN cargo_holds h ON h.active AND h.container_number = i.container_number WHERE i.appointment_id = a.id)
  )
  UPDATE appointments a SET driver_id = v_rafael
    FROM cand WHERE cand.id = a.id AND cand.rn = 1;
END $mot$;

-- ---------------------------------------------------------------------
-- Desenho do Armazém 1 (STS01) e lotes de exemplo nas prateleiras (tela Armazém › Layout 3D)
--   O desenho só é criado se ainda não existir (quem editar não perde o trabalho no seed diário).
--   Prateleiras R01–R06 (costas com costas, 12 módulos, 5 níveis, 2 paletes) = 1.440 posições;
--   áreas de chão: recebimento, quarentena, devolução, expedição, picking e os blocados RUA-A … RUA-F
--   (os endereços que já existiam: as cargas guardadas neles aparecem no 3D).
--   Lotes DEMO-3D-*: recriados a cada execução, ocupando ~60% das prateleiras.
-- ---------------------------------------------------------------------
INSERT INTO warehouse_layouts (id, tenant_id, facility_id, area_id, width_m, depth_m, height_m, elements, flows)
VALUES ('7a000000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001',
        'a0000000-0000-0000-0002-000000000001', 80, 60, 12,
        '[{"id": "dk1", "type": "dock", "code": "W-D1", "short": "D1", "direction": "in", "dockKind": "truck", "x": 0, "y": 4, "rot": 90, "label": "Doca 1"}, {"id": "dk2", "type": "dock", "code": "W-D2", "short": "D2", "direction": "in", "dockKind": "truck", "x": 0, "y": 9, "rot": 90, "label": "Doca 2"}, {"id": "dk3", "type": "dock", "code": "W-D3", "short": "D3", "direction": "in", "dockKind": "truck", "x": 0, "y": 14, "rot": 90, "label": "Doca 3"}, {"id": "dk4", "type": "dock", "code": "W-D4", "short": "D4", "direction": "out", "dockKind": "truck", "x": 0, "y": 42, "rot": 90, "label": "Doca 4"}, {"id": "dk5", "type": "dock", "code": "W-D5", "short": "D5", "direction": "out", "dockKind": "truck", "x": 0, "y": 47, "rot": 90, "label": "Doca 5"}, {"id": "dk6", "type": "dock", "code": "W-D6", "short": "D6", "direction": "both", "dockKind": "container", "x": 27, "y": 59.2, "rot": 0, "label": "Doca 6"}, {"id": "dk7", "type": "dock", "code": "W-D7", "short": "D7", "direction": "both", "dockKind": "container", "x": 33, "y": 59.2, "rot": 0, "label": "Doca 7"}, {"id": "dk8", "type": "dock", "code": "W-D8", "short": "D8", "direction": "both", "dockKind": "container", "x": 39, "y": 59.2, "rot": 0, "label": "Doca 8"}, {"id": "rec", "type": "floor", "label": "Recebimento", "prefix": "REC-", "lanes": 4, "capacity": 12, "stack": 1, "purpose": "receiving", "x": 2, "y": 2, "w": 14, "h": 15, "rot": 0}, {"id": "qua", "type": "floor", "label": "Quarentena", "prefix": "QUA-", "lanes": 2, "capacity": 10, "stack": 2, "purpose": "quarantine", "x": 2, "y": 20, "w": 10, "h": 8, "rot": 0}, {"id": "dev", "type": "floor", "label": "Devolução", "prefix": "DEV-", "lanes": 2, "capacity": 8, "stack": 1, "purpose": "returns", "x": 2, "y": 30, "w": 10, "h": 7, "rot": 0}, {"id": "exp", "type": "floor", "label": "Expedição", "prefix": "EXP-", "lanes": 4, "capacity": 12, "stack": 1, "purpose": "shipping", "x": 2, "y": 40, "w": 14, "h": 17, "rot": 0}, {"id": "pck", "type": "floor", "label": "Picking fracionado", "prefix": "PCK-", "lanes": 4, "capacity": 6, "stack": 1, "purpose": "picking", "x": 26, "y": 40, "w": 16, "h": 9, "rot": 0}, {"id": "bla", "type": "floor", "label": "Blocado rua A", "prefix": "RUA-A-", "lanes": 12, "capacity": 24, "stack": 3, "purpose": "storage", "x": 61, "y": 2.0, "w": 17, "h": 8, "rot": 0}, {"id": "blb", "type": "floor", "label": "Blocado rua B", "prefix": "RUA-B-", "lanes": 12, "capacity": 24, "stack": 3, "purpose": "storage", "x": 61, "y": 11.4, "w": 17, "h": 8, "rot": 0}, {"id": "blc", "type": "floor", "label": "Blocado rua C", "prefix": "RUA-C-", "lanes": 12, "capacity": 24, "stack": 3, "purpose": "storage", "x": 61, "y": 20.8, "w": 17, "h": 8, "rot": 0}, {"id": "bld", "type": "floor", "label": "Blocado rua D", "prefix": "RUA-D-", "lanes": 12, "capacity": 24, "stack": 3, "purpose": "storage", "x": 61, "y": 30.200000000000003, "w": 17, "h": 8, "rot": 0}, {"id": "ble", "type": "floor", "label": "Blocado rua E", "prefix": "RUA-E-", "lanes": 12, "capacity": 24, "stack": 3, "purpose": "storage", "x": 61, "y": 39.6, "w": 17, "h": 8, "rot": 0}, {"id": "blf", "type": "floor", "label": "Blocado rua F", "prefix": "RUA-F-", "lanes": 12, "capacity": 24, "stack": 3, "purpose": "storage", "x": 61, "y": 49.0, "w": 17, "h": 8, "rot": 0}, {"id": "cor", "type": "zone", "kind": "aisle", "label": "Corredor principal", "x": 19, "y": 2, "w": 3.5, "h": 56, "rot": 0}, {"id": "adm", "type": "zone", "kind": "office", "label": "Administrativo", "x": 45, "y": 41, "w": 13, "h": 8, "rot": 0}, {"id": "rcg", "type": "zone", "kind": "charging", "label": "Recarga de empilhadeiras", "x": 45, "y": 51, "w": 9, "h": 6, "rot": 0}, {"id": "sf1", "type": "safety", "label": "Faixa de pedestres", "x": 19, "y": 37, "w": 3.5, "h": 2, "rot": 0}, {"id": "r1", "type": "rack", "street": 1, "modules": 12, "levels": 5, "perLevel": 2, "sides": 2, "x": 25, "y": 3.0, "rot": 0, "label": "Rua 01"}, {"id": "r2", "type": "rack", "street": 2, "modules": 12, "levels": 5, "perLevel": 2, "sides": 2, "x": 25, "y": 8.8, "rot": 0, "label": "Rua 02"}, {"id": "r3", "type": "rack", "street": 3, "modules": 12, "levels": 5, "perLevel": 2, "sides": 2, "x": 25, "y": 14.6, "rot": 0, "label": "Rua 03"}, {"id": "r4", "type": "rack", "street": 4, "modules": 12, "levels": 5, "perLevel": 2, "sides": 2, "x": 25, "y": 20.4, "rot": 0, "label": "Rua 04"}, {"id": "r5", "type": "rack", "street": 5, "modules": 12, "levels": 5, "perLevel": 2, "sides": 2, "x": 25, "y": 26.2, "rot": 0, "label": "Rua 05"}, {"id": "r6", "type": "rack", "street": 6, "modules": 12, "levels": 5, "perLevel": 2, "sides": 2, "x": 25, "y": 32.0, "rot": 0, "label": "Rua 06"}, {"id": "c1", "type": "column", "x": 23.2, "y": 10, "rot": 0}, {"id": "c2", "type": "column", "x": 23.2, "y": 25, "rot": 0}, {"id": "c3", "type": "column", "x": 23.2, "y": 40, "rot": 0}, {"id": "c4", "type": "column", "x": 59.4, "y": 10, "rot": 0}, {"id": "c5", "type": "column", "x": 59.4, "y": 25, "rot": 0}, {"id": "c6", "type": "column", "x": 59.4, "y": 40, "rot": 0}, {"id": "c7", "type": "column", "x": 59.4, "y": 55, "rot": 0}, {"id": "c8", "type": "column", "x": 43, "y": 55, "rot": 0}]'::jsonb,
        '[{"id": "f1", "kind": "receiving", "points": [[1, 6], [9, 9]]}, {"id": "f2", "kind": "putaway", "points": [[16, 9], [20.7, 9], [20.7, 5], [25, 5]]}, {"id": "f3", "kind": "replenishment", "points": [[45, 38], [45, 39.5], [38, 39.5], [38, 42]]}, {"id": "f4", "kind": "picking", "points": [[30, 42], [20.7, 42], [20.7, 48], [16, 48]]}, {"id": "f5", "kind": "shipping", "points": [[9, 48], [1, 44]]}, {"id": "f6", "kind": "returns", "points": [[1, 33], [6, 33]]}]'::jsonb)
ON CONFLICT (area_id) DO NOTHING;
SELECT * FROM layout_sync((SELECT id FROM warehouse_layouts WHERE area_id = 'a0000000-0000-0000-0002-000000000001'));

-- os documentos aduaneiros (mais abaixo) apontam para esses lotes: solta antes e volta a ligar depois
DELETE FROM customs_document_units u USING cargo_lots l
 WHERE u.cargo_lot_id = l.id AND l.lot_number LIKE 'DEMO-3D-%' AND l.facility_id = 'f1111111-0000-0000-0000-000000000001'
   AND NOT EXISTS (SELECT 1 FROM stock_movements m WHERE m.cargo_lot_id = l.id)
   AND NOT EXISTS (SELECT 1 FROM warehouse_job_lots j WHERE j.cargo_lot_id = l.id);
DELETE FROM cargo_lots WHERE lot_number LIKE 'DEMO-3D-%' AND facility_id = 'f1111111-0000-0000-0000-000000000001'
   AND NOT EXISTS (SELECT 1 FROM stock_movements m WHERE m.cargo_lot_id = cargo_lots.id)
   AND NOT EXISTS (SELECT 1 FROM warehouse_job_lots j WHERE j.cargo_lot_id = cargo_lots.id);
DO $demo3d$
DECLARE
  v_lay uuid := (SELECT id FROM warehouse_layouts WHERE area_id = 'a0000000-0000-0000-0002-000000000001');
  v_clients uuid[];
  v_desc text[] := ARRAY['Eletrodomésticos','Pneus','Cerâmica','Autopeças','Bebidas','Papel A4','Tecidos','Resinas plásticas',
                         'Componentes eletrônicos','Fertilizante ensacado','Café torrado','Móveis desmontados','Produtos químicos','Alimentos secos'];
  v_pos text[];
  v_i int; v_n int; v_k int := 1; v_lot uuid; v_pal int;
BEGIN
  IF v_lay IS NULL THEN RETURN; END IF;
  SELECT array_agg(id ORDER BY legal_name) INTO v_clients FROM companies
   WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND company_type IN ('cargo_owner', 'freight_forwarder') AND status = 'active';
  -- posições livres das prateleiras, numa ordem que espalha a ocupação (sempre a mesma)
  SELECT array_agg(su.code ORDER BY md5(su.code)) INTO v_pos FROM storage_units su
   WHERE su.facility_id = 'f1111111-0000-0000-0000-000000000001' AND su.attrs->>'layout' = v_lay::text
     AND su.attrs ? 'module' AND su.status = 'active'
     AND NOT EXISTS (SELECT 1 FROM cargo_lot_positions lp WHERE lp.storage_unit_id = su.id)
     AND NOT EXISTS (SELECT 1 FROM cargo_lots cl WHERE cl.storage_unit_id = su.id AND cl.packages_on_hand > 0);
  IF v_pos IS NULL THEN RETURN; END IF;
  FOR v_i IN 1 .. 60 LOOP
    v_pal := 6 + (v_i * 7) % 17;
    EXIT WHEN v_k + v_pal - 1 > least(array_length(v_pos, 1), 870);
    INSERT INTO cargo_lots (tenant_id, facility_id, lot_number, client_company_id, customs_doc_type, customs_doc_number, description, packaging,
                            packages_total, packages_on_hand, gross_weight_kg, volume_m3, is_dangerous, imo_class, storage_unit_id, status, hold_reason, received_at)
    SELECT '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', 'DEMO-3D-' || lpad(v_i::text, 3, '0'),
           v_clients[1 + (v_i % greatest(array_length(v_clients, 1), 1))], CASE WHEN v_i % 3 = 0 THEN 'DUIMP' ELSE 'DI' END,
           '26/' || lpad((104000 + v_i * 37)::text, 7, '0'),
           v_desc[1 + (v_i % array_length(v_desc, 1))] || ' (paletes)', 'paletes', v_pal * 40, v_pal * 40, v_pal * 820, v_pal * 1.4,
           v_i % 9 = 0, CASE WHEN v_i % 9 = 0 THEN '3' END, su.id,
           CASE WHEN v_i % 13 = 0 THEN 'held' ELSE 'stored' END, CASE WHEN v_i % 13 = 0 THEN 'Conferência da Receita' END,
           now() - make_interval(days => v_i % 20, hours => v_i % 7)
      FROM storage_units su WHERE su.facility_id = 'f1111111-0000-0000-0000-000000000001' AND su.code = v_pos[v_k]
    RETURNING id INTO v_lot;
    FOR v_n IN 0 .. v_pal - 1 LOOP
      INSERT INTO cargo_lot_positions (tenant_id, lot_id, storage_unit_id, pallets, packages)
      SELECT '11111111-1111-1111-1111-111111111111', v_lot, su.id, 1, 40
        FROM storage_units su WHERE su.facility_id = 'f1111111-0000-0000-0000-000000000001' AND su.code = v_pos[v_k + v_n];
    END LOOP;
    v_k := v_k + v_pal;
  END LOOP;
END $demo3d$;

-- ---------------------------------------------------------------------
-- Portal externo (migração 025): despachantes, Receita, TRAs, operador logístico,
-- documentos aduaneiros ligando contêineres e lotes aos donos, e usuários de cada perfil.
--   importador@docka.dev   Importadora Atlântica (importador)
--   exportador@docka.dev   Café Planalto Exportadora (exportador)
--   despachante@docka.dev  Santos Despachos (autorizado pela Importadora Atlântica e pela Metalúrgica Litoral)
--   armador@docka.dev      Linha Azul Navegação
--   receita@docka.dev      Receita Federal (vê tudo do recinto)
-- ---------------------------------------------------------------------
DO $ext$
DECLARE
    t   uuid := '11111111-1111-1111-1111-111111111111';
    f   uuid := 'f1111111-0000-0000-0000-000000000001';
    pwd text := '$argon2id$v=19$m=65536,t=3,p=4$Tb66EHlwNwTp461NIFScWw$b4/UAfCIjur7+ZgHO+Q3PjVypGEANxM3VNArKP55YIQ';
    importers uuid[];
    exporters uuid[];
    b1 uuid := md5('ext-broker-1')::uuid;
    b2 uuid := md5('ext-broker-2')::uuid;
BEGIN
    INSERT INTO companies (id, tenant_id, company_type, legal_name, trade_name, cnpj, city, uf, status) VALUES
     (b1, t, 'customs_broker', 'Santos Despachos Aduaneiros Ltda.', 'Santos Despachos', '61203478000103', 'Santos', 'SP', 'active'),
     (b2, t, 'customs_broker', 'Porto Livre Comissária de Despachos Ltda.', 'Porto Livre Despachos', '61203517000172', 'Santos', 'SP', 'active'),
     (md5('ext-rfb')::uuid, t, 'authority', 'Receita Federal – Alfândega do Porto de Santos', 'Receita Federal (ALF Santos)', NULL, 'Santos', 'SP', 'active'),
     (md5('ext-tra-1')::uuid, t, 'bonded_terminal', 'Retroporto Alemoa Armazéns Gerais Ltda.', 'TRA Alemoa', '61203556000170', 'Santos', 'SP', 'active'),
     (md5('ext-tra-2')::uuid, t, 'bonded_terminal', 'Cubatão Logística Alfandegada S.A.', 'TRA Cubatão', '61203595000177', 'Cubatão', 'SP', 'active'),
     (md5('ext-lo-1')::uuid, t, 'logistics_operator', 'Intermodal Planalto Logística Ltda.', 'Intermodal Planalto', '61203634000136', 'São Paulo', 'SP', 'active')
    ON CONFLICT (id) DO NOTHING;

    SELECT array_agg(id ORDER BY cnpj) INTO importers FROM companies
     WHERE tenant_id = t AND company_type = 'cargo_owner'
       AND cnpj IN ('40005310000113','40005347000141','40005384000150','40005458000158','40005532000136','40005495000166');
    SELECT array_agg(id ORDER BY cnpj) INTO exporters FROM companies
     WHERE tenant_id = t AND company_type = 'cargo_owner'
       AND cnpj IN ('40005606000134','34094549000104','40005569000164','40005421000120','40005495000166');

    -- usuários de cada perfil (mesma senha dos outros usuários de demonstração)
    INSERT INTO users (id, tenant_id, company_id, user_type, name, email, status, locale, password_hash, password_changed_at)
    SELECT u.id, t, c.id, u.utype, u.name, u.email, 'active', 'pt-BR', pwd, now()
      FROM (VALUES
        ('eeeeeeee-0000-0000-0000-000000000011'::uuid, 'cargo_owner', '40005310000113', 'customer', 'Marcos Lima (Importadora Atlântica)', 'importador@docka.dev'),
        ('eeeeeeee-0000-0000-0000-000000000012'::uuid, 'cargo_owner', '40005606000134', 'customer', 'Helena Prado (Café Planalto)', 'exportador@docka.dev'),
        ('eeeeeeee-0000-0000-0000-000000000013'::uuid, 'customs_broker', '61203478000103', 'customer', 'Renata Alves (Santos Despachos)', 'despachante@docka.dev'),
        ('eeeeeeee-0000-0000-0000-000000000014'::uuid, 'shipping_line', '34028316000103', 'customer', 'Tiago Ramos (Linha Azul)', 'armador@docka.dev')
      ) u(id, ctype, cnpj, utype, name, email)
      JOIN companies c ON c.tenant_id = t AND c.company_type = u.ctype AND c.cnpj = u.cnpj
    ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email, password_hash = EXCLUDED.password_hash, company_id = EXCLUDED.company_id,
                                   user_type = EXCLUDED.user_type, status = 'active', failed_attempts = 0, locked_until = NULL;
    INSERT INTO users (id, tenant_id, company_id, user_type, name, email, status, locale, password_hash, password_changed_at)
    VALUES ('eeeeeeee-0000-0000-0000-000000000015', t, md5('ext-rfb')::uuid, 'authority', 'Auditor Carlos Menezes (Receita Federal)', 'receita@docka.dev', 'active', 'pt-BR', pwd, now())
    ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email, password_hash = EXCLUDED.password_hash, company_id = EXCLUDED.company_id,
                                   user_type = 'authority', status = 'active', failed_attempts = 0, locked_until = NULL;
    INSERT INTO user_roles (user_id, role_id, facility_id)
    SELECT u.id, r.id, f
      FROM (VALUES ('eeeeeeee-0000-0000-0000-000000000011'::uuid, 'cargo_owner_user'), ('eeeeeeee-0000-0000-0000-000000000012'::uuid, 'cargo_owner_user'),
                   ('eeeeeeee-0000-0000-0000-000000000013'::uuid, 'customs_broker_user'), ('eeeeeeee-0000-0000-0000-000000000014'::uuid, 'shipping_line_user'),
                   ('eeeeeeee-0000-0000-0000-000000000015'::uuid, 'customs_authority')) u(id, role)
      JOIN roles r ON r.tenant_id IS NULL AND r.code = u.role
     WHERE NOT EXISTS (SELECT 1 FROM user_roles ur WHERE ur.user_id = u.id AND ur.role_id = r.id);

    -- vínculos: quem autorizou qual despachante
    INSERT INTO company_links (id, tenant_id, kind, grantor_company_id, grantee_company_id, valid_from, valid_until, notes, revoked_at)
    SELECT md5('ext-link-' || x.n)::uuid, t, 'customs_broker', c.id, x.broker, current_date - 120, x.until, x.notes, x.revoked
      FROM (VALUES (1, '40005310000113', b1, NULL::date, 'Procuração de 2026', NULL::timestamptz),
                   (2, '40005347000141', b1, current_date + 90, 'Só para a importação de bobinas', NULL),
                   (3, '40005384000150', b2, NULL, NULL, NULL),
                   (4, '40005458000158', b1, NULL, 'Contrato encerrado', now() - interval '20 days')) x(n, cnpj, broker, until, notes, revoked)
      JOIN companies c ON c.tenant_id = t AND c.company_type = 'cargo_owner' AND c.cnpj = x.cnpj
    ON CONFLICT (id) DO NOTHING;

    -- regime de movimentação dos contêineres de importação
    UPDATE yard_inventory SET handling_regime = (ARRAY['PP','PP','PP','PP','PP','PP','PH','PH','HP','HH'])[1 + abs(hashtext(container_number)) % 10]
     WHERE tenant_id = t AND handling_regime IS NULL AND booking_line_id IS NULL AND status NOT IN ('export_full','stuffed_awaiting_ship','empty_for_stuffing');

    -- exportação: exportador nos bookings e contêineres cheios ligados à linha do booking do mesmo navio
    UPDATE bookings b SET shipper_company_id = exporters[1 + abs(hashtext(b.booking_number)) % array_length(exporters, 1)]
     WHERE b.tenant_id = t AND b.shipper_company_id IS NULL;
    UPDATE yard_inventory y SET booking_line_id = (
             SELECT bl.id FROM booking_lines bl JOIN bookings b ON b.id = bl.booking_id
              WHERE b.vessel_visit_id = y.vessel_visit_id ORDER BY md5(bl.id::text || y.container_number) LIMIT 1)
     WHERE y.tenant_id = t AND y.booking_line_id IS NULL AND y.status IN ('export_full','stuffed_awaiting_ship','empty_for_stuffing');

    -- importação: um BL por contêiner (já vem no estoque) e, para 70% deles, a declaração (DI ou DUIMP)
    INSERT INTO customs_documents (id, tenant_id, facility_id, doc_type, number, direction, consignee_company_id, shipping_line_id, vessel_visit_id,
                                   regime, presence_ref, presence_at, issued_at, delivered_at, created_at)
    SELECT md5('ext-bl-' || y.bl_number)::uuid, t, y.facility_id, 'BL', y.bl_number, 'import',
           importers[1 + abs(hashtext(y.bl_number)) % array_length(importers, 1)], v.shipping_line_id, y.vessel_visit_id,
           CASE WHEN abs(hashtext(y.bl_number || 'r')) % 10 = 0 THEN 'LCL' ELSE 'FCL' END,
           '0826' || lpad((abs(hashtext(y.bl_number)) % 100000000)::text, 8, '0'),
           CASE WHEN y.arrived_at IS NOT NULL THEN least(now(), y.arrived_at + interval '6 hours') END,
           (COALESCE(y.arrived_at, now()) - interval '25 days')::date, y.departed_at, COALESCE(y.arrived_at, now()) - interval '2 days'
      FROM yard_inventory y LEFT JOIN vessel_visits v ON v.id = y.vessel_visit_id
     WHERE y.tenant_id = t AND y.bl_number IS NOT NULL AND y.booking_line_id IS NULL
       AND y.status NOT IN ('export_full','stuffed_awaiting_ship','empty_for_stuffing')
    ON CONFLICT (tenant_id, doc_type, number) DO NOTHING;

    INSERT INTO customs_documents (id, tenant_id, facility_id, doc_type, number, direction, parent_id, consignee_company_id, broker_company_id,
                                   shipping_line_id, vessel_visit_id, regime, channel, cif_value_usd, registered_at, cleared_at, delivered_at, created_at)
    SELECT md5('ext-di-' || d.number)::uuid, t, d.facility_id,
           CASE WHEN abs(hashtext(d.number)) % 3 = 0 THEN 'DUIMP' ELSE 'DI' END,
           CASE WHEN abs(hashtext(d.number)) % 3 = 0 THEN '26BR' || lpad((abs(hashtext(d.number || 'n')) % 10000000)::text, 7, '0') || '-' || (abs(hashtext(d.number)) % 10)
                ELSE '26/' || lpad((abs(hashtext(d.number || 'n')) % 10000000)::text, 7, '0') || '-' || (abs(hashtext(d.number)) % 10) END,
           'import', d.id, d.consignee_company_id,
           CASE WHEN abs(hashtext(d.number || 'b')) % 10 < 6 THEN b1 ELSE b2 END,
           d.shipping_line_id, d.vessel_visit_id, d.regime,
           (ARRAY['green','green','green','green','green','green','green','yellow','yellow','red'])[1 + abs(hashtext(d.number || 'c')) % 10],
           (abs(hashtext(d.number || 'v')) % 400000 + 8000)::numeric(14,2),
           CASE WHEN d.presence_at IS NOT NULL THEN least(now() - interval '1 hour', d.presence_at + interval '1 day') END,
           CASE WHEN d.delivered_at IS NOT NULL THEN d.delivered_at - interval '1 day'
                WHEN d.presence_at IS NOT NULL AND abs(hashtext(d.number || 'k')) % 5 < 3 AND d.presence_at + interval '2 days' < now() THEN d.presence_at + interval '2 days' END,
           d.delivered_at, d.created_at + interval '1 day'
      FROM customs_documents d
     WHERE d.tenant_id = t AND d.doc_type = 'BL' AND d.id = md5('ext-bl-' || d.number)::uuid
       AND (d.delivered_at IS NOT NULL OR abs(hashtext(d.number || 'd')) % 10 < 7)
    ON CONFLICT (tenant_id, doc_type, number) DO NOTHING;

    INSERT INTO customs_document_units (tenant_id, document_id, container_number, gross_weight_kg)
    SELECT t, d.id, y.container_number,
           CASE WHEN y.gross_weight_kg IS NOT NULL THEN round(y.gross_weight_kg * (CASE WHEN abs(hashtext(y.container_number)) % 25 = 0 THEN 0.82 ELSE 1 END)) END
      FROM customs_documents d
      JOIN customs_documents bl ON bl.id = COALESCE(d.parent_id, d.id) AND bl.doc_type = 'BL'
      JOIN yard_inventory y ON y.tenant_id = t AND y.bl_number = bl.number
     WHERE d.tenant_id = t AND d.direction = 'import'
    ON CONFLICT (document_id, container_number) WHERE container_number IS NOT NULL DO NOTHING;

    -- exportação: uma DU-E por booking, com os contêineres e a presença de carga na entrada
    INSERT INTO customs_documents (id, tenant_id, facility_id, doc_type, number, direction, consignee_company_id, shipping_line_id, vessel_visit_id,
                                   presence_at, registered_at, cleared_at, created_at)
    SELECT md5('ext-due-' || b.booking_number)::uuid, t, f, 'DUE', '26BR' || lpad((abs(hashtext(b.booking_number)) % 1000000000)::text, 9, '0'), 'export',
           b.shipper_company_id, b.shipping_line_id, b.vessel_visit_id,
           (SELECT min(y.arrived_at) + interval '2 hours' FROM yard_inventory y JOIN booking_lines bl ON bl.id = y.booking_line_id WHERE bl.booking_id = b.id),
           (SELECT min(y.arrived_at) - interval '1 day' FROM yard_inventory y JOIN booking_lines bl ON bl.id = y.booking_line_id WHERE bl.booking_id = b.id),
           (SELECT min(y.arrived_at) + interval '8 hours' FROM yard_inventory y JOIN booking_lines bl ON bl.id = y.booking_line_id WHERE bl.booking_id = b.id
              HAVING min(y.arrived_at) + interval '8 hours' < now()),
           now() - interval '10 days'
      FROM bookings b
     WHERE b.tenant_id = t AND EXISTS (SELECT 1 FROM yard_inventory y JOIN booking_lines bl ON bl.id = y.booking_line_id WHERE bl.booking_id = b.id)
    ON CONFLICT (tenant_id, doc_type, number) DO NOTHING;
    INSERT INTO customs_document_units (tenant_id, document_id, container_number, gross_weight_kg)
    SELECT t, md5('ext-due-' || b.booking_number)::uuid, y.container_number, y.gross_weight_kg
      FROM yard_inventory y JOIN booking_lines bl ON bl.id = y.booking_line_id JOIN bookings b ON b.id = bl.booking_id
     WHERE y.tenant_id = t AND EXISTS (SELECT 1 FROM customs_documents d WHERE d.id = md5('ext-due-' || b.booking_number)::uuid)
    ON CONFLICT (document_id, container_number) WHERE container_number IS NOT NULL DO NOTHING;

    -- carga solta: a declaração que já está no lote vira documento ligado ao lote
    INSERT INTO customs_documents (id, tenant_id, facility_id, doc_type, number, direction, consignee_company_id, broker_company_id, regime,
                                   presence_at, registered_at, cleared_at, created_at)
    SELECT DISTINCT ON (l.customs_doc_type, l.customs_doc_number)
           md5('ext-lot-' || l.customs_doc_type || l.customs_doc_number)::uuid, t, l.facility_id, l.customs_doc_type, l.customs_doc_number,
           CASE WHEN l.customs_doc_type = 'DUE' THEN 'export' WHEN l.customs_doc_type = 'DTA' THEN 'transit' ELSE 'import' END,
           l.client_company_id, CASE WHEN abs(hashtext(l.customs_doc_number)) % 2 = 0 THEN b1 ELSE b2 END, 'LCL',
           least(now(), l.received_at + interval '3 hours'),
           CASE WHEN l.received_at + interval '1 day' < now() THEN l.received_at + interval '1 day' END,
           CASE WHEN l.status IN ('partially_out','out') AND l.received_at + interval '2 days' < now() THEN l.received_at + interval '2 days' END, l.received_at
      FROM cargo_lots l
     WHERE l.tenant_id = t AND l.customs_doc_type IN ('DI','DUIMP','DTA','DUE') AND l.customs_doc_number ~ '^[A-Za-z0-9./-]{3,40}$'
       AND l.received_at IS NOT NULL
    ON CONFLICT (tenant_id, doc_type, number) DO NOTHING;
    INSERT INTO customs_document_units (tenant_id, document_id, cargo_lot_id, packages, gross_weight_kg)
    SELECT t, d.id, l.id, NULLIF(l.packages_total, 0), NULLIF(l.gross_weight_kg, 0)
      FROM cargo_lots l JOIN customs_documents d ON d.tenant_id = t AND d.doc_type = l.customs_doc_type AND d.number = l.customs_doc_number
     WHERE l.tenant_id = t
    ON CONFLICT (document_id, cargo_lot_id) WHERE cargo_lot_id IS NOT NULL DO NOTHING;
END $ext$;

-- ---------------------------------------------------------------------
-- SAV completo (migração 026): janelas das operações novas, booking de carga solta,
-- notas fiscais, registros eletrônicos da Rodolog (um liberado, um aguardando) e averbações
-- ---------------------------------------------------------------------
INSERT INTO slot_templates (id, tenant_id, facility_id, operation_type_id, weekdays, start_time, end_time, slot_minutes, capacity, priority_reserved, valid_from)
SELECT x.id::uuid, '11111111-1111-1111-1111-111111111111', 'f1111111-0000-0000-0000-000000000001', o.id, '{1,2,3,4,5,6}', x.st::time, x.en::time, 60, x.cap, 0, current_date - 30
  FROM (VALUES ('51000000-0000-0000-0000-000000000011', 'IMP_FULL_IN',   '06:00', '22:00', 8),
               ('51000000-0000-0000-0000-000000000012', 'SCAN_WEIGH',    '07:00', '19:00', 4),
               ('51000000-0000-0000-0000-000000000013', 'EMPTY_RELEASE', '06:00', '22:00', 8),
               ('51000000-0000-0000-0000-000000000014', 'BREAKBULK_OUT', '12:00', '18:00', 6)) AS x(id, code, st, en, cap)
  JOIN operation_types o ON o.code = x.code AND o.tenant_id = '11111111-1111-1111-1111-111111111111'
ON CONFLICT (id) DO NOTHING;
SELECT * FROM sync_time_slots('f1111111-0000-0000-0000-000000000001', current_date, current_date + 30);

DO $sav$
DECLARE
    t   uuid := '11111111-1111-1111-1111-111111111111';
    f   uuid := 'f1111111-0000-0000-0000-000000000001';
    rod uuid;
    planalto uuid;
    broker uuid := md5('ext-broker-1')::uuid;
    visit uuid; line uuid; d1 record; d2 record; ex record;
    k text; s int; dv int;
BEGIN
    PERFORM set_config('app.tenant_id', t::text, true);
    SELECT id INTO planalto FROM companies WHERE tenant_id = t AND company_type = 'cargo_owner' AND cnpj = '40005606000134';
    SELECT id INTO rod FROM companies WHERE tenant_id = t AND company_type = 'trucking' AND cnpj = '45120378000167';

    -- booking de carga solta do Café Planalto (ova via armazém), num navio que ainda vai atracar
    SELECT v.id, v.shipping_line_id INTO visit, line FROM vessel_visits v
     WHERE v.tenant_id = t AND v.facility_id = f AND v.phase IN ('created','inbound') AND v.shipping_line_id IS NOT NULL ORDER BY v.eta LIMIT 1;
    IF visit IS NOT NULL THEN
        INSERT INTO bookings (id, tenant_id, vessel_visit_id, shipping_line_id, booking_number, shipper_company_id, status, source, purpose, category, reference,
                              stuffing_planned_at, pod_unlocode, fnd_unlocode, billing_cnpj, billing_name, created_by_company_id)
        VALUES (md5('sav-bk-1')::uuid, t, visit, line, 'CSPLA0001', planalto, 'active', 'portal', 'via_warehouse', 'normal', 'Pedido 4471 – café verde',
                now() + interval '2 days', 'NLRTM', 'DEHAM', '40005606000134', 'Café Planalto Exportadora Ltda.', planalto)
        ON CONFLICT (id) DO NOTHING;
        INSERT INTO booking_lines (id, tenant_id, booking_id, pod_unlocode, iso_type, cargo_kind, quantity, is_reefer, is_dangerous)
        VALUES (md5('sav-bk-1-l1')::uuid, t, md5('sav-bk-1')::uuid, 'NLRTM', '22G1', 'container', 3, false, false)
        ON CONFLICT (id) DO NOTHING;
        -- NF de exportação da carga solta, com chave de acesso válida (dígito verificador calculado)
        k := '35' || to_char(current_date, 'YYMM') || '40005606000134' || '55' || '001' || lpad('4471', 9, '0') || '1' || '00004471';
        s := 0;
        FOR i IN 0..42 LOOP s := s + substr(k, 43 - i, 1)::int * (2 + (i % 8)); END LOOP;
        dv := 11 - (s % 11); IF dv >= 10 THEN dv := 0; END IF;
        INSERT INTO fiscal_invoices (id, tenant_id, facility_id, purpose, access_key, number, series, issued_on, cfop, issuer_cnpj, issuer_name, company_id,
                                     booking_number, vessel_visit_id, total_value, created_by_company_id)
        VALUES (md5('sav-nf-1')::uuid, t, f, 'export_breakbulk', k || dv, 4471, 1, current_date - 1, '7101', '40005606000134', 'Café Planalto Exportadora Ltda.', planalto,
                'CSPLA0001', visit, 412800, planalto)
        ON CONFLICT (id) DO NOTHING;
        INSERT INTO fiscal_invoice_items (id, tenant_id, invoice_id, line, ncm, description, quantity, packaging, marks, gross_weight_kg, net_weight_kg)
        VALUES (md5('sav-nf-1-i1')::uuid, t, md5('sav-nf-1')::uuid, 1, '09011110', 'Café verde em grão, arábica, sacas de 60 kg', 640, 'Saca', 'PLA-4471', 38720, 38400)
        ON CONFLICT (id) DO NOTHING;
    END IF;

    -- registros eletrônicos da Rodolog: um já liberado (todos os documentos OK) e um aguardando a conferência
    SELECT d.doc_type, d.number, d.id, min(u.container_number) AS ctr INTO d1 FROM customs_documents d JOIN customs_document_units u ON u.document_id = d.parent_id
      JOIN yard_inventory y ON y.container_number = u.container_number AND y.departed_at IS NULL AND container_number_ok(y.container_number)
     WHERE d.tenant_id = t AND d.doc_type = 'DI' GROUP BY d.doc_type, d.number, d.id ORDER BY d.number LIMIT 1;
    SELECT d.doc_type, d.number, d.id, min(u.container_number) AS ctr INTO d2 FROM customs_documents d JOIN customs_document_units u ON u.document_id = d.parent_id
      JOIN yard_inventory y ON y.container_number = u.container_number AND y.departed_at IS NULL AND container_number_ok(y.container_number)
     WHERE d.tenant_id = t AND d.doc_type = 'DI' AND d.number > d1.number GROUP BY d.doc_type, d.number, d.id ORDER BY d.number LIMIT 1;
    IF d1.id IS NOT NULL THEN
        UPDATE customs_documents SET cleared_at = COALESCE(cleared_at, now() - interval '3 hours'), registered_at = COALESCE(registered_at, now() - interval '1 day') WHERE id = d1.id;
        INSERT INTO electronic_registrations (id, tenant_id, facility_id, number, kind, status, carrier_company_id, customs_document_id, doc_type, doc_number,
              vehicle_id, truck_config, driver_id, ctrc_number, ctrc_date, ctrc_series, transport_nf, containers, container_numbers, flags, released_at)
        VALUES (md5('sav-re-1')::uuid, t, f, 'RE-900001', 'import_container', 'released', rod, d1.id, d1.doc_type, d1.number,
                'e0000000-0000-0000-0000-000000000011', 'bug1', 'd0000000-0000-0000-0000-000000000007', '88412', current_date, '1',
                jsonb_build_object('number', 15521, 'series', 1, 'issuedOn', current_date::text, 'cfop', '5353', 'ipiValue', 0, 'icmsValue', 312.4, 'totalValue', 2603.5),
                jsonb_build_array(jsonb_build_object('number', d1.ctr, 'seals', jsonb_build_array(jsonb_build_object('code', 'ML-' || right(d1.ctr, 6), 'type', 'armador')))),
                ARRAY[d1.ctr], '{"nf":"ok","bl":"ok","ex":"ok","icms":"ok","di":"ok","ad":"ok","sc":"ok","cpf":"ok","val":"ok"}', now() - interval '2 hours')
        ON CONFLICT (id) DO NOTHING;
    END IF;
    IF d2.id IS NOT NULL THEN
        INSERT INTO electronic_registrations (id, tenant_id, facility_id, number, kind, status, carrier_company_id, customs_document_id, doc_type, doc_number,
              vehicle_id, truck_config, driver_id, ctrc_number, ctrc_date, containers, container_numbers, flags, flag_notes)
        VALUES (md5('sav-re-2')::uuid, t, f, 'RE-900002', 'import_container', 'pending', rod, d2.id, d2.doc_type, d2.number,
                'e0000000-0000-0000-0000-000000000021', 'bug1', 'd0000000-0000-0000-0000-000000000009', '88415', current_date,
                jsonb_build_array(jsonb_build_object('number', d2.ctr, 'seals', '[]'::jsonb)), ARRAY[d2.ctr],
                '{"nf":"ok","bl":"ok","cpf":"ok","di":"nok"}', 'DI ainda sem desembaraço')
        ON CONFLICT (id) DO NOTHING;
    END IF;

    -- averbações pedidas pela Santos Despachos: uma aguardando o terminal, uma com divergência
    SELECT d.number AS bl, min(u.container_number) AS ctr, c.cnpj, c.legal_name INTO ex FROM customs_documents d JOIN customs_document_units u ON u.document_id = d.id
      JOIN companies c ON c.id = d.consignee_company_id
     WHERE d.tenant_id = t AND d.doc_type = 'BL' AND c.cnpj = '40005310000113'
       AND NOT EXISTS (SELECT 1 FROM customs_documents x WHERE x.parent_id = d.id) GROUP BY d.number, c.cnpj, c.legal_name ORDER BY d.number LIMIT 1;
    IF ex.bl IS NOT NULL THEN
        INSERT INTO averbacao_requests (id, tenant_id, facility_id, number, kind, status, requester_company_id, presence_ref, importer_cnpj, importer_name, doc_type, doc_number,
                                        reference, cleared_on, icms_linked, containers, created_at)
        VALUES (md5('sav-av-1')::uuid, t, f, 'AV-900001', 'declaration', 'requested', broker, '0826' || right(ex.bl, 8), ex.cnpj, ex.legal_name, 'DI', '26/7700001-1',
                'Ref. cliente IA-2291', current_date, true, ARRAY[ex.ctr], now() - interval '40 minutes'),
               (md5('sav-av-2')::uuid, t, f, 'AV-900002', 'declaration', 'divergent', broker, NULL, ex.cnpj, ex.legal_name, 'DUIMP', '26BR7700002-2',
                NULL, current_date, false, '{}', now() - interval '3 hours')
        ON CONFLICT (id) DO NOTHING;
        UPDATE averbacao_requests SET decision_notes = 'Número da DUIMP não confere com o Siscomex. Corrija e peça de novo.' WHERE id = md5('sav-av-2')::uuid AND decision_notes IS NULL;
    END IF;
END $sav$;

-- ---------------------------------------------------------------------
-- Solicitações ao terminal (migração 027): uma de cada situação para a demonstração.
--   SR-900001 posicionamento (Santos Despachos p/ Importadora Atlântica) – aguardando o terminal
--   SR-900002 desova para armazém (Importadora Atlântica) – aceita, com data marcada
--   SR-900003 recebimento antecipado (Café Planalto) – terminal pediu correção
--   SR-900004 troca de sacado (Café Planalto) – concluída
-- ---------------------------------------------------------------------
DO $req$
DECLARE
    t uuid := '11111111-1111-1111-1111-111111111111';
    fac uuid := 'f1111111-0000-0000-0000-000000000001';
    broker uuid; atl uuid; plan uuid; ana uuid; u_b uuid; u_i uuid; u_e uuid;
    imp1 text; imp2 text; exp1 record; vv uuid;
BEGIN
    IF to_regclass('public.service_requests') IS NULL THEN RETURN; END IF;
    PERFORM set_config('app.tenant_id', t::text, true);
    SELECT id INTO broker FROM companies WHERE tenant_id = t AND cnpj = '61203478000103';
    SELECT id INTO atl FROM companies WHERE tenant_id = t AND cnpj = '40005310000113';
    SELECT id INTO plan FROM companies WHERE tenant_id = t AND cnpj = '40005606000134';
    SELECT id INTO u_b FROM users WHERE email = 'despachante@docka.dev';
    SELECT id INTO u_i FROM users WHERE email = 'importador@docka.dev';
    SELECT id INTO u_e FROM users WHERE email = 'exportador@docka.dev';
    SELECT id INTO ana FROM users WHERE email = 'ana@docka.dev';
    IF broker IS NULL OR atl IS NULL OR plan IS NULL THEN RETURN; END IF;
    IF EXISTS (SELECT 1 FROM service_requests WHERE tenant_id = t AND number = 'SR-900001') THEN RETURN; END IF;

    SELECT container_number INTO imp1 FROM yard_inventory WHERE facility_id = fac AND departed_at IS NULL AND status = 'import_full' ORDER BY container_number LIMIT 1;
    SELECT container_number INTO imp2 FROM yard_inventory WHERE facility_id = fac AND departed_at IS NULL AND status = 'import_full' ORDER BY container_number OFFSET 1 LIMIT 1;
    SELECT y.container_number, y.vessel_visit_id, b.booking_number INTO exp1
      FROM yard_inventory y LEFT JOIN booking_lines bl ON bl.id = y.booking_line_id LEFT JOIN bookings b ON b.id = bl.booking_id
     WHERE y.facility_id = fac AND y.departed_at IS NULL AND y.status = 'export_full' ORDER BY y.container_number LIMIT 1;
    SELECT id INTO vv FROM vessel_visits WHERE tenant_id = t AND phase IN ('inbound','arrived','working') ORDER BY eta LIMIT 1;

    INSERT INTO service_requests (id, tenant_id, facility_id, number, type, status, requester_company_id, client_company_id, created_by, data, key_value,
                                  container_numbers, notes, term_accepted_at, scheduled_for, last_notes, handled_by, decided_at, created_at)
    VALUES
     (md5('sr-1')::uuid, t, fac, 'SR-900001', 'positioning', 'submitted', broker, atl, u_b,
      jsonb_build_object('direction','import','by','container','container',imp1,'responsibleDoc','40005310000113','reason','agriculture','liOrSample','sample'),
      imp1, ARRAY[imp1], 'Amostra para o MAPA, se possível pela manhã.', NULL, NULL, NULL, NULL, NULL, now() - interval '2 hours'),
     (md5('sr-2')::uuid, t, fac, 'SR-900002', 'unstuffing_warehouse', 'accepted', atl, NULL, u_i,
      jsonb_build_object('by','container','container',imp2,'unstuffType','total','entryDate',to_char(current_date, 'YYYY-MM-DD'),'crossDocking',false),
      imp2, ARRAY[imp2], NULL, now() - interval '1 day', (current_date + 1 + time '09:00') AT TIME ZONE 'America/Sao_Paulo',
      'Desova na doca 6. Conferente da RFB confirmado.', ana, now() - interval '20 hours', now() - interval '1 day'),
     (md5('sr-3')::uuid, t, fac, 'SR-900003', 'early_receipt', 'needs_info', plan, NULL, u_e,
      jsonb_build_object('booking',COALESCE(exp1.booking_number,'CSPLA0001'),'isoCode','22G1','container',COALESCE(exp1.container_number,'MSKU7654328'),
                         'vesselVisitId',COALESCE(exp1.vessel_visit_id, vv),'intendedAt',to_char((now() + interval '2 days') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:00:00"Z"')),
      COALESCE(exp1.container_number,'MSKU7654328'), ARRAY[COALESCE(exp1.container_number,'MSKU7654328')], NULL, now() - interval '5 hours', NULL,
      'O booking informado é de outro navio. Confira o booking e o código ISO.', ana, now() - interval '3 hours', now() - interval '5 hours'),
     (md5('sr-4')::uuid, t, fac, 'SR-900004', 'billing_change', 'done', plan, NULL, u_e,
      jsonb_build_object('dueNumber','26BR0004417821','quantity',2,'currentDoc','40005606000134','currentName','Café Planalto Export.',
                         'newDoc','50007110000153','newName','Coop. Planalto','billingReference','PO-2291'),
      '26BR0004417821', '{}', NULL, NULL, NULL, 'Sacado alterado no faturamento.', ana, now() - interval '2 days', now() - interval '3 days')
    ON CONFLICT DO NOTHING;
    UPDATE service_requests SET vessel_visit_id = (data->>'vesselVisitId')::uuid WHERE id = md5('sr-3')::uuid AND data->>'vesselVisitId' IS NOT NULL;

    INSERT INTO service_request_events (tenant_id, request_id, action, status, notes, user_id, by_terminal, created_at) VALUES
     (t, md5('sr-1')::uuid, 'created', 'submitted', 'Amostra para o MAPA, se possível pela manhã.', u_b, false, now() - interval '2 hours'),
     (t, md5('sr-2')::uuid, 'created', 'submitted', NULL, u_i, false, now() - interval '1 day'),
     (t, md5('sr-2')::uuid, 'accept', 'accepted', 'Desova na doca 6. Conferente da RFB confirmado.', ana, true, now() - interval '20 hours'),
     (t, md5('sr-3')::uuid, 'created', 'submitted', NULL, u_e, false, now() - interval '5 hours'),
     (t, md5('sr-3')::uuid, 'ask_info', 'needs_info', 'O booking informado é de outro navio. Confira o booking e o código ISO.', ana, true, now() - interval '3 hours'),
     (t, md5('sr-4')::uuid, 'created', 'submitted', NULL, u_e, false, now() - interval '3 days'),
     (t, md5('sr-4')::uuid, 'done', 'done', 'Sacado alterado no faturamento.', ana, true, now() - interval '2 days');
END $req$;

-- ---------------------------------------------------------------------
-- Financeiro (migração 028): tabela de armazenagem do STS01 e uma base de consulta de demonstração,
-- como se tivesse vindo do billing (importação, exportação, armador; pagas, a vencer, vencidas e
-- pré-faturas). Os arquivos de demonstração (chave "demo/…") são PDFs gerados na hora pela API.
-- ---------------------------------------------------------------------
DO $fin$
DECLARE
    t uuid := '11111111-1111-1111-1111-111111111111';
    fac uuid := 'f1111111-0000-0000-0000-000000000001';
    p record; i int; d date; st text; did uuid; area text; ctr text; vname text; voy text;
BEGIN
    IF to_regclass('public.billing_documents') IS NULL THEN RETURN; END IF;
    PERFORM set_config('app.tenant_id', t::text, true);
    INSERT INTO storage_tariffs (id, tenant_id, facility_id, regime, name, valid_from, periods, extras, notes)
    VALUES (md5('tar-imp')::uuid, t, fac, 'import', 'Armazenagem importação 2026', '2026-01-01',
            '[{"days":7,"percentCif":0.25,"min20":420,"min40":630},{"days":7,"percentCif":0.45,"min20":560,"min40":840},{"days":10,"percentCif":0.65,"min20":780,"min40":1170}]',
            '[{"label":"Movimentação (THC2)","per":"container","amount":380},{"label":"Pesagem","per":"container","amount":95},{"label":"Emissão de documentos","per":"document","amount":60}]',
            'Valores de demonstração. Períodos de 7, 7 e 10 dias; depois o 3º período se repete.'),
           (md5('tar-exp')::uuid, t, fac, 'export', 'Armazenagem exportação 2026', '2026-01-01',
            '[{"days":7,"percentCif":0,"min20":0,"min40":0},{"days":7,"percentCif":0,"min20":180,"min40":270}]',
            '[{"label":"Recebimento antecipado","per":"container","amount":150}]',
            'Exportação: 7 dias livres; depois valor fixo por contêiner a cada 7 dias.')
    ON CONFLICT (id) DO NOTHING;

    IF EXISTS (SELECT 1 FROM billing_documents WHERE tenant_id = t AND external_id LIKE 'DEMO-%') THEN RETURN; END IF;
    SELECT vs.name, COALESCE(v.voyage_in, v.voyage_out) INTO vname, voy FROM vessel_visits v JOIN vessels vs ON vs.id = v.vessel_id WHERE v.tenant_id = t ORDER BY v.eta DESC NULLS LAST LIMIT 1;
    FOR p IN SELECT * FROM (VALUES
        ('40005310000113', 'Importadora Atlântica Ltda.', 'import', 12),
        ('40005347000141', 'Metalúrgica Litoral', 'import', 5),
        ('61203478000103', 'Santos Despachos', 'import', 4),
        ('40005606000134', 'Café Planalto Export.', 'export', 10),
        ('34028316000103', 'Linha Azul', 'shipping_line', 8)
      ) x(cnpj, name, area, n)
    LOOP
        FOR i IN 1..p.n LOOP
            d := current_date - (i * 9 - 4);
            st := CASE WHEN p.area = 'shipping_line' AND i <= 2 THEN 'pre_invoice' WHEN i = 1 THEN 'issued' WHEN i % 5 = 2 THEN 'issued' ELSE 'paid' END;
            SELECT container_number INTO ctr FROM yard_inventory WHERE tenant_id = t ORDER BY md5(container_number || p.cnpj || i) LIMIT 1;
            INSERT INTO billing_documents (tenant_id, facility_id, external_id, area, status, number, series, nfe, issued_on, due_on, paid_on, amount,
                                           payer_cnpj, payer_name, payer_company_id, customs_doc_type, customs_doc_number, bl, booking, vessel_name, voyage,
                                           draft, service_order, po, service, reference, container_numbers)
            VALUES (t, fac, 'DEMO-' || left(p.cnpj, 8) || '-' || i, p.area, st,
                    CASE WHEN st = 'pre_invoice' THEN NULL ELSE (40000 + abs(hashtext(p.cnpj || i)) % 9000)::text END, '1',
                    CASE WHEN st = 'pre_invoice' THEN NULL ELSE (2026000000 + abs(hashtext(p.cnpj || i || 'nfe')) % 900000)::text END,
                    d, d + 15, CASE WHEN st = 'paid' THEN d + 10 + (i % 4) END,
                    round((800 + abs(hashtext(p.cnpj || i || 'v')) % 24000)::numeric + 0.37, 2),
                    p.cnpj, p.name, (SELECT id FROM companies WHERE tenant_id = t AND cnpj = p.cnpj LIMIT 1),
                    CASE WHEN p.area = 'import' THEN (ARRAY['DI','DUIMP','DTA'])[1 + i % 3] END,
                    CASE WHEN p.area = 'import' THEN '26/' || lpad((abs(hashtext(p.cnpj || i || 'di')) % 9999999)::text, 7, '0') || '-' || (i % 10) END,
                    CASE WHEN p.area = 'import' THEN 'MEDU' || lpad((abs(hashtext(p.cnpj || i || 'bl')) % 999999)::text, 6, '0') END,
                    CASE WHEN p.area <> 'import' THEN 'BK' || lpad((abs(hashtext(p.cnpj || i || 'bk')) % 99999)::text, 5, '0') END,
                    vname, voy,
                    CASE WHEN p.area <> 'import' THEN 'DR-' || (1000 + i) END,
                    'OS-' || (70000 + abs(hashtext(p.cnpj || i || 'os')) % 9999),
                    CASE WHEN p.area = 'shipping_line' THEN 'PO-' || (5500 + i) END,
                    CASE p.area WHEN 'import' THEN 'Armazenagem e movimentação de importação' WHEN 'export' THEN 'Armazenagem de exportação'
                                ELSE (ARRAY['Movimentação de bordo','Remoção de vazios','Overtime'])[1 + i % 3] END,
                    NULL, ARRAY[ctr])
            RETURNING id INTO did;
            INSERT INTO billing_files (tenant_id, document_id, kind, file_key, file_name, content_type, size_bytes, sha256)
            SELECT t, did, k, 'demo/' || k, k || '-' || i || '.pdf', 'application/pdf', 900, md5(did::text || k)
              FROM unnest(CASE WHEN st = 'pre_invoice' THEN ARRAY['statement']
                               WHEN st = 'paid' THEN ARRAY['statement','nfe_pdf']
                               ELSE ARRAY['statement','nfe_pdf','boleto'] END) k;
        END LOOP;
    END LOOP;
    -- uma vencida (a vencer há 40 dias e não paga)
    UPDATE billing_documents SET status = 'issued', paid_on = NULL, due_on = current_date - 5 WHERE external_id = 'DEMO-40005310-5';
END $fin$;

-- ---------------------------------------------------------------------
-- Outros perfis (migração 029): armador, operador logístico e TRA.
--   tra@docka.dev       TRA Alemoa (conferentes, CE/DTA com destino ao recinto, vistoria complementar)
--   operador@docka.dev  Intermodal Planalto (viagens e agendamento ferroviário)
-- Idempotente: as datas acompanham o dia em que o seed roda.
-- ---------------------------------------------------------------------
DO $p5$
DECLARE
    t   uuid := '11111111-1111-1111-1111-111111111111';
    f   uuid := 'f1111111-0000-0000-0000-000000000001';
    pwd text := '$argon2id$v=19$m=65536,t=3,p=4$Tb66EHlwNwTp461NIFScWw$b4/UAfCIjur7+ZgHO+Q3PjVypGEANxM3VNArKP55YIQ';
    tra uuid := md5('ext-tra-1')::uuid;
    lo  uuid := md5('ext-lo-1')::uuid;
    ats uuid;
    laz uuid;
    rail uuid;
BEGIN
    SELECT id INTO ats FROM companies WHERE tenant_id = t AND company_type = 'shipping_line' AND cnpj = '34720246000150';
    SELECT id INTO laz FROM companies WHERE tenant_id = t AND company_type = 'shipping_line' AND cnpj = '34028316000103';
    SELECT id INTO rail FROM companies WHERE tenant_id = t AND company_type = 'rail_operator' ORDER BY cnpj LIMIT 1;
    IF NOT EXISTS (SELECT 1 FROM companies WHERE id = tra) THEN RETURN; END IF;

    INSERT INTO users (id, tenant_id, company_id, user_type, name, email, status, locale, password_hash, password_changed_at) VALUES
     ('eeeeeeee-0000-0000-0000-000000000016', t, tra, 'customer', 'Paula Nogueira (TRA Alemoa)', 'tra@docka.dev', 'active', 'pt-BR', pwd, now()),
     ('eeeeeeee-0000-0000-0000-000000000017', t, lo, 'customer', 'Bruno Seixas (Intermodal Planalto)', 'operador@docka.dev', 'active', 'pt-BR', pwd, now())
    ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email, password_hash = EXCLUDED.password_hash, company_id = EXCLUDED.company_id,
                                   user_type = EXCLUDED.user_type, status = 'active', failed_attempts = 0, locked_until = NULL;
    INSERT INTO user_roles (user_id, role_id, facility_id)
    SELECT u.id, r.id, f
      FROM (VALUES ('eeeeeeee-0000-0000-0000-000000000016'::uuid, 'bonded_terminal_user'), ('eeeeeeee-0000-0000-0000-000000000017'::uuid, 'logistics_operator_user')) u(id, role)
      JOIN roles r ON r.tenant_id IS NULL AND r.code = u.role
     WHERE NOT EXISTS (SELECT 1 FROM user_roles ur WHERE ur.user_id = u.id AND ur.role_id = r.id);

    -- viagens joint: a Atlântico Sul tem espaço (slot) nos navios da Linha Azul
    IF ats IS NOT NULL THEN
        INSERT INTO vessel_visit_joints (id, tenant_id, vessel_visit_id, line_company_id, joint_voyage)
        SELECT md5('p5-joint-' || x.v)::uuid, t, x.v::uuid, ats, x.voy
          FROM (VALUES ('7e000000-0000-0000-0000-000000000002', '612A'), ('7e000000-0000-0000-0000-000000000003', '027A')) x(v, voy)
         WHERE EXISTS (SELECT 1 FROM vessel_visits WHERE id = x.v::uuid)
        ON CONFLICT DO NOTHING;
    END IF;

    -- bloqueios de frete do armador: um ativo e um já liberado
    IF laz IS NOT NULL THEN
        INSERT INTO cargo_holds (tenant_id, facility_id, container_number, hold_type, source_system, active, applied_at, released_at, release_notes, external_ref)
        SELECT t, y.facility_id, y.container_number, 'shipping_line', 'demo', x.n = 1, now() - interval '2 days',
               CASE WHEN x.n = 2 THEN now() - interval '1 day' END, CASE WHEN x.n = 2 THEN 'Frete pago (comprovante 4471)' END, 'DEMO-FRETE-' || x.n
          FROM (VALUES (1), (2)) x(n)
          JOIN LATERAL (SELECT y0.* FROM yard_inventory y0 JOIN vessel_visits v ON v.id = y0.vessel_visit_id
                         WHERE y0.tenant_id = t AND y0.departed_at IS NULL AND v.shipping_line_id = laz AND y0.booking_line_id IS NULL
                           AND NOT EXISTS (SELECT 1 FROM cargo_holds h WHERE h.container_number = y0.container_number AND h.active)
                         ORDER BY y0.container_number OFFSET x.n - 1 LIMIT 1) y ON true
         WHERE NOT EXISTS (SELECT 1 FROM cargo_holds h WHERE h.tenant_id = t AND h.external_ref = 'DEMO-FRETE-' || x.n);
    END IF;

    -- operador logístico: duas viagens de trem planejadas e contêineres agendados na de carregamento
    IF rail IS NOT NULL THEN
        INSERT INTO trains (id, tenant_id, facility_id, train_code, operator_company_id, direction, scheduled_at, status, requested_by_company_id,
                            planned_full, planned_empty, planned_wagons, notes)
        VALUES (md5('p5-train-1')::uuid, t, f, 'IPL-C01', rail, 'outbound', date_trunc('hour', now()) + interval '30 hours', 'planned', lo, 4, 0, 2, 'Exportação · janela da manhã'),
               (md5('p5-train-2')::uuid, t, f, 'IPL-D01', rail, 'inbound', date_trunc('hour', now()) + interval '54 hours', 'planned', lo, 6, 2, 4, NULL)
        ON CONFLICT (id) DO UPDATE SET scheduled_at = EXCLUDED.scheduled_at WHERE trains.status = 'planned';
        INSERT INTO rail_bookings (id, tenant_id, train_id, company_id, container_number, booking_number, iso_type, is_full, wagon_number, service_order)
        SELECT md5('p5-rb-' || y.container_number)::uuid, t, md5('p5-train-1')::uuid, lo, y.container_number, b.booking_number, y.iso_type, COALESCE(y.is_full, true),
               'PQD 70' || (1230 + row_number() OVER (ORDER BY y.container_number) / 3), 'OS-' || (88100 + row_number() OVER (ORDER BY y.container_number))
          FROM yard_inventory y LEFT JOIN booking_lines bl ON bl.id = y.booking_line_id LEFT JOIN bookings b ON b.id = bl.booking_id
         WHERE y.tenant_id = t AND y.departed_at IS NULL AND y.container_number IS NOT NULL
           AND NOT EXISTS (SELECT 1 FROM rail_bookings rb WHERE rb.train_id = md5('p5-train-1')::uuid)
         ORDER BY (y.status = 'export_full') DESC, y.container_number LIMIT 3
        ON CONFLICT DO NOTHING;
    END IF;

    -- TRA: conferentes (válido, vencendo e vencido)
    INSERT INTO company_inspectors (id, tenant_id, company_id, cpf, name, rf, id_issuer, id_issued_on, valid_until)
    VALUES (md5('p5-insp-1')::uuid, t, tra, '52998224725', 'Rogério Batista', 'RF-20871', 'SSP/SP', current_date - 400, current_date + 330),
           (md5('p5-insp-2')::uuid, t, tra, '11144477735', 'Luciana Freitas', 'RF-21944', 'SSP/SP', current_date - 700, current_date + 12),
           (md5('p5-insp-3')::uuid, t, tra, '39053344705', 'Edson Moraes', NULL, 'DETRAN/SP', current_date - 900, current_date - 20)
    ON CONFLICT (id) DO UPDATE SET valid_until = EXCLUDED.valid_until, id_issued_on = EXCLUDED.id_issued_on WHERE company_inspectors.removed_at IS NULL;

    -- TRA: DTAs com destino ao recinto (filhas de BLs de importação sem declaração)
    UPDATE customs_documents SET bonded_terminal_company_id = tra WHERE tenant_id = t AND doc_type = 'DTA' AND bonded_terminal_company_id IS NULL;
    IF (SELECT count(*) FROM customs_documents WHERE tenant_id = t AND bonded_terminal_company_id = tra) < 4 THEN
        INSERT INTO customs_documents (id, tenant_id, facility_id, doc_type, number, direction, parent_id, consignee_company_id, shipping_line_id,
                                       vessel_visit_id, bonded_terminal_company_id, presence_at, registered_at, created_at)
        SELECT md5('p5-dta-' || bl.number)::uuid, t, bl.facility_id, 'DTA', '26/07' || lpad((abs(hashtext(bl.number)) % 100000)::text, 5, '0'), 'transit',
               bl.id, bl.consignee_company_id, bl.shipping_line_id, bl.vessel_visit_id, tra, bl.presence_at,
               CASE WHEN bl.presence_at IS NOT NULL THEN bl.presence_at + interval '5 hours' END, now() - interval '1 day'
          FROM customs_documents bl
         WHERE bl.tenant_id = t AND bl.doc_type = 'BL' AND bl.delivered_at IS NULL AND bl.cancelled_at IS NULL
           AND NOT EXISTS (SELECT 1 FROM customs_documents c WHERE c.parent_id = bl.id)
         ORDER BY bl.number LIMIT 3
        ON CONFLICT DO NOTHING;
    END IF;
END $p5$;

-- ---------------------------------------------------------------------
-- Ro-Ro / Terminal de Veículos (migração 030): STS03
--   roro@docka.dev       supervisor Ro-Ro
--   conferente@docka.dev conferente Ro-Ro
-- Criado uma vez (ids fixos); os testes criam e limpam os próprios veículos.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION pg_temp.vin_fix(v text) RETURNS text LANGUAGE plpgsql IMMUTABLE AS $f$
DECLARE s int := 0; c text; n int; w int[] := ARRAY[8,7,6,5,4,3,2,10,0,9,8,7,6,5,4,3,2]; r int;
BEGIN
    FOR i IN 1..17 LOOP
        c := substr(v, i, 1);
        n := CASE WHEN c ~ '[0-9]' THEN c::int ELSE position(c IN 'ABCDEFGH') END;
        IF c ~ '[J-R]' THEN n := (ARRAY[1,2,3,4,5,0,7,0,9])[ascii(c) - ascii('J') + 1]; END IF;
        IF c ~ '[S-Z]' THEN n := ascii(c) - ascii('S') + 2; END IF;
        s := s + n * w[i];
    END LOOP;
    r := s % 11;
    RETURN overlay(v PLACING CASE WHEN r = 10 THEN 'X' ELSE r::text END FROM 9 FOR 1);
END $f$;

DO $roro$
DECLARE
    t    uuid := '11111111-1111-1111-1111-111111111111';
    f    uuid := 'f1111111-0000-0000-0000-000000000003';
    pwd  text := '$argon2id$v=19$m=65536,t=3,p=4$Tb66EHlwNwTp461NIFScWw$b4/UAfCIjur7+ZgHO+Q3PjVypGEANxM3VNArKP55YIQ';
    exp_co uuid; imp_co uuid; laz uuid; ats uuid;
    v_exp uuid := '7e000000-0000-0000-0000-000000000301';
    v_imp uuid := '7e000000-0000-0000-0000-000000000302';
    r record; lane uuid; k int;
BEGIN
    INSERT INTO facilities (id, tenant_id, code, name, facility_type, settings)
    VALUES (f, t, 'STS03', 'Terminal de Veículos Santos', 'roro_terminal', '{"roro":{"bumperGapM":0.5,"requireCheckDigit":true}}')
    ON CONFLICT (id) DO NOTHING;
    IF EXISTS (SELECT 1 FROM storage_units WHERE facility_id = f) THEN RETURN; END IF;   -- já semeado
    PERFORM set_config('app.allow_purge', 'on', true);

    INSERT INTO companies (tenant_id, company_type, legal_name, trade_name, cnpj, city, uf, status) VALUES
     (t, 'cargo_owner', 'Montadora Vale do Paraíba Ltda', 'Montadora Vale', '62001110000125', 'Taubaté', 'SP', 'active'),
     (t, 'cargo_owner', 'AutoSul Importação de Veículos S.A.', 'AutoSul Importadora', '62001148000106', 'Santos', 'SP', 'active')
    ON CONFLICT DO NOTHING;
    SELECT id INTO exp_co FROM companies WHERE tenant_id = t AND cnpj = '62001110000125';
    SELECT id INTO imp_co FROM companies WHERE tenant_id = t AND cnpj = '62001148000106';
    SELECT id INTO laz FROM companies WHERE tenant_id = t AND cnpj = '34028316000103';
    SELECT id INTO ats FROM companies WHERE tenant_id = t AND cnpj = '34720246000150';

    -- usuários do terminal de veículos
    INSERT INTO users (id, tenant_id, name, email, status, locale, password_hash, password_changed_at) VALUES
     ('eeeeeeee-0000-0000-0000-000000000030', t, 'Renata Prado (Ro-Ro)', 'roro@docka.dev', 'active', 'pt-BR', pwd, now()),
     ('eeeeeeee-0000-0000-0000-000000000031', t, 'Diego Lemos (conferente)', 'conferente@docka.dev', 'active', 'pt-BR', pwd, now())
    ON CONFLICT (id) DO UPDATE SET password_hash = EXCLUDED.password_hash, status = 'active';
    INSERT INTO user_roles (user_id, role_id, facility_id)
    SELECT u.id, r2.id, f FROM (VALUES ('eeeeeeee-0000-0000-0000-000000000030'::uuid, 'roro_supervisor'), ('eeeeeeee-0000-0000-0000-000000000031'::uuid, 'roro_clerk')) u(id, role)
      JOIN roles r2 ON r2.tenant_id IS NULL AND r2.code = u.role
     WHERE NOT EXISTS (SELECT 1 FROM user_roles ur WHERE ur.user_id = u.id AND ur.role_id = r2.id);

    -- navio PCTC e escalas (exportação a chegar; importação já descarregada)
    INSERT INTO vessels (id, tenant_id, name, imo_number, vessel_type, flag, loa_m) VALUES
     ('fe000000-0000-0000-0000-000000000301', t, 'AUTO ESTRELA', '9784310', 'pctc', 'NO', 200),
     ('fe000000-0000-0000-0000-000000000302', t, 'GRAND MERIDIAN', '9802217', 'pctc', 'PA', 199.9)
    ON CONFLICT (id) DO NOTHING;
    INSERT INTO vessel_visits (id, tenant_id, facility_id, vessel_id, visit_ref, classification, shipping_line_id, voyage_in, voyage_out, phase, eta, etd, ata, atd)
    VALUES (v_exp, t, f, 'fe000000-0000-0000-0000-000000000301', 'AUES031S', 'deepsea', laz, '031N', '031S', 'inbound', now() + interval '2 days', now() + interval '3 days', NULL, NULL),
           (v_imp, t, f, 'fe000000-0000-0000-0000-000000000302', 'GRME118N', 'deepsea', ats, '118N', '118S', 'departed', now() - interval '3 days', now() - interval '2 days',
            now() - interval '3 days', now() - interval '2 days')
    ON CONFLICT (id) DO NOTHING;

    -- pátio: parques, zonas, blocos e faixas
    INSERT INTO storage_units (id, tenant_id, facility_id, parent_id, code, name, unit_type, covered) VALUES
     (md5('ro-EXP')::uuid, t, f, NULL, 'EXP', 'Pátio de exportação', 'vehicle_park', false),
     (md5('ro-IMP')::uuid, t, f, NULL, 'IMP', 'Pátio de importação', 'vehicle_park', false),
     (md5('ro-EXP-A')::uuid, t, f, md5('ro-EXP')::uuid, 'EXP-A', 'Zona A', 'vehicle_zone', false),
     (md5('ro-EXP-B')::uuid, t, f, md5('ro-EXP')::uuid, 'EXP-B', 'Zona B · pesados', 'vehicle_zone', false),
     (md5('ro-IMP-A')::uuid, t, f, md5('ro-IMP')::uuid, 'IMP-A', 'Zona A', 'vehicle_zone', false),
     (md5('ro-EXP-A1')::uuid, t, f, md5('ro-EXP-A')::uuid, 'EXP-A1', 'Bloco A1', 'vehicle_block', false),
     (md5('ro-EXP-A2')::uuid, t, f, md5('ro-EXP-A')::uuid, 'EXP-A2', 'Bloco A2', 'vehicle_block', false),
     (md5('ro-EXP-B1')::uuid, t, f, md5('ro-EXP-B')::uuid, 'EXP-B1', 'Bloco B1', 'vehicle_block', false),
     (md5('ro-IMP-A1')::uuid, t, f, md5('ro-IMP-A')::uuid, 'IMP-A1', 'Bloco A1', 'vehicle_block', false),
     (md5('ro-IMP-A2')::uuid, t, f, md5('ro-IMP-A')::uuid, 'IMP-A2', 'Garagem coberta', 'vehicle_block', true);
    FOR r IN SELECT * FROM (VALUES ('EXP-A1', 6, 18.0, 75.0, false), ('EXP-A2', 6, 18.0, 75.0, false), ('EXP-B1', 3, 24.0, 90.0, false),
                                   ('IMP-A1', 6, 18.0, 75.0, false), ('IMP-A2', 4, 12.0, 50.0, true)) x(blk, n, ceu, len, cov) LOOP
        FOR k IN 1..r.n LOOP
            INSERT INTO storage_units (id, tenant_id, facility_id, parent_id, code, unit_type, ceu_capacity, lane_length_m, covered, row_label, col_label, uom)
            VALUES (md5('ro-' || r.blk || '-' || lpad(k::text, 2, '0'))::uuid, t, f, md5('ro-' || r.blk)::uuid, r.blk || '-' || lpad(k::text, 2, '0'), 'vehicle_lane',
                    r.ceu, r.len, r.cov, 'R' || ((k + 1) / 2), 'C' || (2 - k % 2), 'un');
        END LOOP;
    END LOOP;
    UPDATE storage_units SET status = 'blocked', status_reason = 'Piso em manutenção' WHERE id = md5('ro-EXP-A2-06')::uuid;

    -- exportação: 54 carros no pátio para Zeebrugge / Bremerhaven, 16 avisados ainda não chegaram
    FOR k IN 1..70 LOOP
        lane := CASE WHEN k <= 54 THEN md5('ro-' || CASE WHEN k <= 36 THEN 'EXP-A1-' || lpad((1 + (k - 1) / 6)::text, 2, '0')
                                                         ELSE 'EXP-A2-' || lpad((1 + (k - 37) / 6)::text, 2, '0') END)::uuid END;
        INSERT INTO cargo_vehicles (id, tenant_id, facility_id, vin, brand, model, color, unit_type, length_m, width_m, height_m, weight_t, ceu, flow,
                                    vessel_visit_id, pol_unlocode, pod_unlocode, bl_booking, owner_company_id, shipper_company_id, shipping_line_id, free_days,
                                    key_tag, key_location, key_count, storage_unit_id, status, arrived_at, created_at)
        VALUES (md5('ro-veh-exp-' || k)::uuid, t, f, pg_temp.vin_fix('9BWAB45U0SP' || lpad((300100 + k)::text, 6, '0')), 'Volkswagen',
                (ARRAY['Polo Track 1.0','Nivus 200 TSI','T-Cross 200 TSI','Virtus 1.0'])[1 + k % 4], (ARRAY['Branco Cristal','Prata Sirius','Preto Ninja','Cinza Platinum'])[1 + k % 4],
                'car', (ARRAY[4.07, 4.27, 4.20, 4.56])[1 + k % 4], 1.75, 1.50, 1.12,
                round(((ARRAY[4.07, 4.27, 4.20, 4.56])[1 + k % 4] * 1.75 / (4.125 * 1.55))::numeric, 2), 'export',
                v_exp, 'BRSSZ', CASE WHEN k % 3 = 0 THEN 'DEBRV' ELSE 'BEZEE' END, 'BKAUES031-' || (1 + k % 3), exp_co, exp_co, laz, 7,
                CASE WHEN k <= 54 THEN 'KT-' || lpad(k::text, 4, '0') END, CASE WHEN k <= 54 THEN 'Claviculário 1 · gancho ' || k END, CASE WHEN k <= 54 THEN 2 END,
                lane, CASE WHEN k <= 54 THEN 'in_yard' ELSE 'expected' END, CASE WHEN k <= 54 THEN now() - ((60 - k) || ' hours')::interval END,
                now() - interval '5 days')
        ON CONFLICT DO NOTHING;
    END LOOP;
    -- pesados sem VIN (identificador provisório) na zona B
    INSERT INTO cargo_vehicles (id, tenant_id, facility_id, vin, temp_id, brand, model, unit_type, length_m, width_m, height_m, weight_t, ceu, flow, vessel_visit_id,
                                pol_unlocode, pod_unlocode, bl_booking, owner_company_id, shipper_company_id, shipping_line_id, free_days, no_key, storage_unit_id, status, arrived_at, created_at)
    VALUES (md5('ro-veh-hh-1')::uuid, t, f, 'MAQ-2026-0001', true, 'Agrícola', 'Colheitadeira 9250', 'high_heavy', 11.4, 3.5, 3.9, 16.8, round((11.4 * 3.5 / (4.125 * 1.55))::numeric, 2),
            'export', v_exp, 'BRSSZ', 'BEZEE', 'BKAUES031-HH', exp_co, exp_co, laz, 7, true, md5('ro-EXP-B1-01')::uuid, 'in_yard', now() - interval '30 hours', now() - interval '5 days'),
           (md5('ro-veh-hh-2')::uuid, t, f, 'MAQ-2026-0002', true, 'Construção', 'Escavadeira 320', 'high_heavy', 9.5, 3.2, 3.1, 22.5, round((9.5 * 3.2 / (4.125 * 1.55))::numeric, 2),
            'export', v_exp, 'BRSSZ', 'DEBRV', 'BKAUES031-HH', exp_co, exp_co, laz, 7, true, md5('ro-EXP-B1-01')::uuid, 'in_yard', now() - interval '26 hours', now() - interval '5 days')
    ON CONFLICT DO NOTHING;

    -- importação descarregada da GRAND MERIDIAN: 40 carros, 3 ainda sem posição
    FOR k IN 1..40 LOOP
        lane := CASE WHEN k <= 37 THEN md5('ro-' || CASE WHEN k <= 30 THEN 'IMP-A1-' || lpad((1 + (k - 1) / 6)::text, 2, '0')
                                                         ELSE 'IMP-A2-' || lpad((1 + (k - 31) / 4)::text, 2, '0') END)::uuid END;
        INSERT INTO cargo_vehicles (id, tenant_id, facility_id, vin, brand, model, color, unit_type, length_m, width_m, height_m, weight_t, ceu, flow,
                                    vessel_visit_id, pol_unlocode, pod_unlocode, bl_booking, owner_company_id, consignee_company_id, shipping_line_id, free_days,
                                    key_tag, key_location, key_count, storage_unit_id, status, arrived_at, customs_released, created_at)
        VALUES (md5('ro-veh-imp-' || k)::uuid, t, f, pg_temp.vin_fix('LGXCE4CB0S' || lpad((2100 + k)::text, 7, '0')), 'BYD',
                (ARRAY['Dolphin Mini','Song Pro DM-i','Seal'])[1 + k % 3], (ARRAY['Azul Atlântico','Branco Neve','Cinza Grafite'])[1 + k % 3],
                'car', (ARRAY[3.78, 4.74, 4.80])[1 + k % 3], 1.82, 1.58, 1.4,
                round(((ARRAY[3.78, 4.74, 4.80])[1 + k % 3] * 1.82 / (4.125 * 1.55))::numeric, 2), 'import',
                v_imp, 'CNSHA', 'BRSSZ', 'GRME118-BL' || (1 + k % 4), imp_co, imp_co, ats, 10,
                'KT-I' || lpad(k::text, 3, '0'), 'Claviculário 2 · gancho ' || k, 2,
                lane, CASE WHEN k <= 37 THEN 'in_yard' ELSE 'discharged' END, now() - interval '3 days' + (k || ' minutes')::interval, k > 25, now() - interval '9 days')
        ON CONFLICT DO NOTHING;
    END LOOP;

    -- histórico: aviso, recebimento/descarga e estacionamento
    INSERT INTO vehicle_events (tenant_id, facility_id, vehicle_id, event_type, occurred_at, source, data)
    SELECT t, f, v.id, 'advised', v.created_at, 'import', jsonb_build_object('vin', v.vin, 'flow', v.flow, 'unitType', v.unit_type, 'ceu', v.ceu)
      FROM cargo_vehicles v WHERE v.facility_id = f;
    INSERT INTO vehicle_events (tenant_id, facility_id, vehicle_id, event_type, occurred_at, source, data)
    SELECT t, f, v.id, CASE WHEN v.flow = 'import' THEN 'discharged' ELSE 'received' END, v.arrived_at, CASE WHEN v.flow = 'import' THEN 'mobile' ELSE 'gate' END,
           CASE WHEN v.flow = 'import' THEN jsonb_build_object('ramp', 'stern', 'gang', 'A') ELSE jsonb_build_object('via', 'carrier') END
      FROM cargo_vehicles v WHERE v.facility_id = f AND v.arrived_at IS NOT NULL;
    INSERT INTO vehicle_events (tenant_id, facility_id, vehicle_id, event_type, occurred_at, source, storage_unit_id)
    SELECT t, f, v.id, 'parked', v.arrived_at + interval '25 minutes', 'mobile', v.storage_unit_id
      FROM cargo_vehicles v WHERE v.facility_id = f AND v.storage_unit_id IS NOT NULL;

    -- bloqueios: aduaneiro nas importações sem DI desembaraçada, avaria, financeiro e armador
    INSERT INTO vehicle_holds (tenant_id, vehicle_id, hold_type, reason, applied_at, source)
    SELECT t, v.id, 'customs', 'Aguardando desembaraço da DI', v.arrived_at, 'system' FROM cargo_vehicles v
     WHERE v.facility_id = f AND v.flow = 'import' AND NOT v.customs_released;
    INSERT INTO vehicle_holds (tenant_id, vehicle_id, hold_type, reason, applied_at, source) VALUES
     (t, md5('ro-veh-imp-3')::uuid, 'damage', 'Risco profundo na porta traseira esquerda (descarga)', now() - interval '3 days', 'inspection'),
     (t, md5('ro-veh-imp-28')::uuid, 'payment', 'Armazenagem em aberto', now() - interval '1 day', 'web'),
     (t, md5('ro-veh-exp-5')::uuid, 'line', 'Booking com frete a confirmar', now() - interval '20 hours', 'web');
    INSERT INTO vehicle_events (tenant_id, facility_id, vehicle_id, event_type, occurred_at, source, data)
    SELECT t, f, h.vehicle_id, 'held', h.applied_at, 'system', jsonb_build_object('holdType', h.hold_type, 'reason', h.reason)
      FROM vehicle_holds h JOIN cargo_vehicles v ON v.id = h.vehicle_id WHERE v.facility_id = f;
END $roro$;

-- Ro-Ro R1 (migração 031): manifestos das escalas de demonstração do STS03
DO $man$
DECLARE t uuid := '11111111-1111-1111-1111-111111111111'; f uuid := 'f1111111-0000-0000-0000-000000000003';
BEGIN
    IF NOT EXISTS (SELECT 1 FROM vessel_visits WHERE id = '7e000000-0000-0000-0000-000000000301') THEN RETURN; END IF;
    INSERT INTO roro_manifests (id, tenant_id, facility_id, reference, vessel_visit_id, direction, line_company_id, shipper_company_id, free_days, expected_at, status, closed_at, created_at)
    SELECT md5('ro-man-exp')::uuid, t, f, 'AUES031S-E', '7e000000-0000-0000-0000-000000000301'::uuid, 'export', vv.shipping_line_id,
           (SELECT id FROM companies WHERE tenant_id = t AND cnpj = '62001110000125'), 7, vv.eta - interval '1 day', 'open', NULL, now() - interval '5 days'
      FROM vessel_visits vv WHERE vv.id = '7e000000-0000-0000-0000-000000000301'
    UNION ALL
    SELECT md5('ro-man-imp')::uuid, t, f, 'GRME118N-I', '7e000000-0000-0000-0000-000000000302'::uuid, 'import', vv.shipping_line_id,
           NULL, 10, vv.eta, 'closed', vv.atd, now() - interval '9 days'
      FROM vessel_visits vv WHERE vv.id = '7e000000-0000-0000-0000-000000000302'
    ON CONFLICT (id) DO NOTHING;
    UPDATE cargo_vehicles SET manifest_id = md5('ro-man-exp')::uuid
     WHERE facility_id = f AND vessel_visit_id = '7e000000-0000-0000-0000-000000000301' AND flow = 'export' AND manifest_id IS NULL AND id::text IN (
           SELECT md5('ro-veh-exp-' || k)::uuid::text FROM generate_series(1, 70) k UNION SELECT md5('ro-veh-hh-' || k)::uuid::text FROM generate_series(1, 2) k);
    UPDATE cargo_vehicles SET manifest_id = md5('ro-man-imp')::uuid
     WHERE facility_id = f AND vessel_visit_id = '7e000000-0000-0000-0000-000000000302' AND flow = 'import' AND manifest_id IS NULL
       AND id::text IN (SELECT md5('ro-veh-imp-' || k)::uuid::text FROM generate_series(1, 40) k);
    INSERT INTO roro_manifest_imports (id, tenant_id, manifest_id, file_name, file_format, layout, dry_run, rows_total, rows_created, created_at)
    VALUES (md5('ro-man-exp-imp')::uuid, t, md5('ro-man-exp')::uuid, 'AUES031S_montadora_vale.xlsx', 'xlsx', 'A', false, 72, 72, now() - interval '5 days'),
           (md5('ro-man-imp-imp')::uuid, t, md5('ro-man-imp')::uuid, 'GRME118N_manifest.csv', 'csv', 'B', false, 40, 40, now() - interval '9 days')
    ON CONFLICT (id) DO NOTHING;
END $man$;

-- Ro-Ro R2 (migração 032): porto do terminal, plano de convés dos navios, descarga da GRAND MERIDIAN
DO $ramp$
DECLARE t uuid := '11111111-1111-1111-1111-111111111111'; f uuid := 'f1111111-0000-0000-0000-000000000003';
        vsl record; d int; h text; k int; op uuid := md5('ro-op-grme-dis')::uuid; exp_co uuid;
BEGIN
    IF NOT EXISTS (SELECT 1 FROM facilities WHERE id = f) THEN RETURN; END IF;
    UPDATE facilities SET settings = jsonb_set(settings, '{roro,port}', '"BRSSZ"') WHERE id = f AND settings->'roro'->>'port' IS NULL;
    -- PIN VW (etiqueta de 7 dígitos) dos carros de exportação: o conferente pode ler a etiqueta em vez do VIN
    UPDATE cargo_vehicles SET scan_codes = ARRAY['30' || lpad(g.n::text, 5, '0')]
      FROM generate_series(1, 70) g(n) WHERE cargo_vehicles.id = md5('ro-veh-exp-' || g.n)::uuid AND cargo_vehicles.scan_codes = '{}';
    -- plano de convés: 6 decks, porões H1–H3 (proa, meio, popa), 4 faixas por porão
    FOR vsl IN SELECT id FROM vessels WHERE id IN ('fe000000-0000-0000-0000-000000000301', 'fe000000-0000-0000-0000-000000000302') LOOP
        IF EXISTS (SELECT 1 FROM roro_vessel_decks WHERE vessel_id = vsl.id) THEN CONTINUE; END IF;
        FOR d IN 1..6 LOOP
            INSERT INTO roro_vessel_decks (id, tenant_id, vessel_id, deck_no, name, height_m, max_height_m)
            VALUES (md5('ro-deck-' || vsl.id || '-' || d)::uuid, t, vsl.id, d, CASE d WHEN 1 THEN 'Deck pesado' WHEN 6 THEN 'Deck superior' END,
                    2 + (d - 1) * 2.5, CASE WHEN d = 1 THEN 5.0 WHEN d IN (2, 3) THEN 2.6 ELSE 2.1 END);
            FOREACH h IN ARRAY ARRAY['H1', 'H2', 'H3'] LOOP
                FOR k IN 1..4 LOOP
                    INSERT INTO roro_vessel_lanes (tenant_id, deck_id, hold, code, seq, length_m, ceu_capacity, max_weight_t, no_go)
                    VALUES (t, md5('ro-deck-' || vsl.id || '-' || d)::uuid, h, d || '-' || h || '-' || lpad(k::text, 2, '0'), k, 60, CASE WHEN d = 1 THEN 24 ELSE 12 END,
                            CASE WHEN d = 1 THEN 150 ELSE 22 END, d = 3 AND h = 'H2' AND k = 1);
                END LOOP;
            END LOOP;
        END LOOP;
    END LOOP;
    -- descarga já feita da GRAND MERIDIAN 118N: duas gangues pela rampa de popa
    IF NOT EXISTS (SELECT 1 FROM roro_ramp_ops WHERE id = op) THEN
        INSERT INTO roro_ramp_ops (id, tenant_id, facility_id, vessel_visit_id, operation, ramp_mode, berth, gangs, status, started_at, closed_at)
        SELECT op, t, f, '7e000000-0000-0000-0000-000000000302', 'discharge', 'stern', 'Berço 37',
               '[{"code":"A","lead":"Marcos Silva","drivers":["João","Pedro","Luiz","Carla"]},{"code":"B","lead":"Ana Torres","drivers":["Rafael","Bruno","Tiago"]}]'::jsonb,
               'closed', min(arrived_at) - interval '5 minutes', max(arrived_at) + interval '10 minutes'
          FROM cargo_vehicles WHERE vessel_visit_id = '7e000000-0000-0000-0000-000000000302' AND flow = 'import';
        INSERT INTO roro_tally (tenant_id, op_id, vehicle_id, gang, driver_name, read_mode, raw_read, tallied_at)
        SELECT t, op, v.id, CASE WHEN row_number() OVER (ORDER BY v.vin) % 2 = 0 THEN 'B' ELSE 'A' END,
               (ARRAY['João','Pedro','Luiz','Carla','Rafael','Bruno','Tiago'])[1 + (row_number() OVER (ORDER BY v.vin))::int % 7],
               CASE WHEN row_number() OVER (ORDER BY v.vin) % 3 = 0 THEN 'tail' ELSE 'scan' END, right(v.vin, 6), v.arrived_at
          FROM cargo_vehicles v WHERE v.vessel_visit_id = '7e000000-0000-0000-0000-000000000302' AND v.flow = 'import' AND v.status <> 'expected';
        INSERT INTO roro_tally_exceptions (tenant_id, op_id, kind, read_value, gang, notes, status, created_at, reviewed_at, review_notes)
        VALUES (t, op, 'extra_unit', 'LGXCE4CB9S0009999', 'B', 'Unidade a bordo sem aviso', 'rejected', now() - interval '3 days', now() - interval '3 days',
                'Carga de outro porto: permaneceu a bordo');
    END IF;
    -- um MAFI de exportação (roll-trailer) com instruções de peação, para empilhar carga
    SELECT id INTO exp_co FROM companies WHERE tenant_id = t AND cnpj = '62001110000125';
    INSERT INTO cargo_vehicles (id, tenant_id, facility_id, vin, temp_id, brand, model, unit_type, length_m, width_m, height_m, weight_t, ceu, flow, vessel_visit_id,
                                pol_unlocode, pod_unlocode, bl_booking, owner_company_id, shipper_company_id, free_days, no_key, storage_unit_id, status, arrived_at,
                                lashing_notes, manifest_id)
    SELECT md5('ro-veh-mafi-1')::uuid, t, f, 'MAFI-ES-40001', true, 'MAFI', 'Roll-trailer 40''', 'mafi', 12.2, 2.6, 0.8, 9.5, round((12.2 * 2.6 / (4.125 * 1.55))::numeric, 2),
           'export', '7e000000-0000-0000-0000-000000000301', 'BRSSZ', 'BEZEE', 'BKAUES031-HH', exp_co, exp_co, 7, true, md5('ro-EXP-B1-02')::uuid, 'in_yard', now() - interval '20 hours',
           'Peação com 8 correntes de 10 t; calços nas 4 rodas; cargas até 40 t por nível', md5('ro-man-exp')::uuid
     WHERE EXISTS (SELECT 1 FROM storage_units WHERE id = md5('ro-EXP-B1-02')::uuid)
    ON CONFLICT DO NOTHING;
END $ramp$;

-- Ro-Ro R3 (migração 033): claviculários, posição na faixa, GPS, ocorrências e uma chave fora (oficina)
DO $yard$
DECLARE t uuid := '11111111-1111-1111-1111-111111111111'; f uuid := 'f1111111-0000-0000-0000-000000000003';
        b1 uuid := md5('ro-kb-1')::uuid; b2 uuid := md5('ro-kb-2')::uuid; rc uuid := md5('ro-kr-demo-1')::uuid;
BEGIN
    IF NOT EXISTS (SELECT 1 FROM facilities WHERE id = f) OR EXISTS (SELECT 1 FROM roro_key_boxes WHERE facility_id = f) THEN RETURN; END IF;
    INSERT INTO roro_key_boxes (id, tenant_id, facility_id, code, name, slots) VALUES
     (b1, t, f, 'CLAV-1', 'Claviculário exportação · portaria 2', 120),
     (b2, t, f, 'CLAV-2', 'Claviculário importação · garagem', 60),
     (md5('ro-kb-3')::uuid, t, f, 'CLAV-3', 'Reserva', 40);
    -- chaves no claviculário: exportação (gancho = número do carro) e importação
    UPDATE cargo_vehicles v SET key_box_id = b1, key_slot = g.n, key_location = 'CLAV-1 · ' || g.n
      FROM generate_series(1, 54) g(n) WHERE v.id = md5('ro-veh-exp-' || g.n)::uuid AND v.status = 'in_yard' AND v.key_box_id IS NULL;
    UPDATE cargo_vehicles v SET key_box_id = b2, key_slot = g.n, key_location = 'CLAV-2 · ' || g.n
      FROM generate_series(1, 40) g(n) WHERE v.id = md5('ro-veh-imp-' || g.n)::uuid AND v.status IN ('in_yard','discharged','held') AND v.key_box_id IS NULL
       AND g.n NOT IN (3, 38);
    -- posição na faixa (ordem de chegada) e GPS da alocação, perto do berço 37 em Santos
    UPDATE cargo_vehicles v SET yard_slot = x.pos, yard_lat = -23.928 - x.pos * 0.00004 - (x.lane_n % 7) * 0.0002, yard_lng = -46.322 + (x.lane_n % 11) * 0.0003
      FROM (SELECT c.id, row_number() OVER (PARTITION BY c.storage_unit_id ORDER BY c.arrived_at, c.vin)::int AS pos, dense_rank() OVER (ORDER BY c.storage_unit_id)::int AS lane_n
              FROM cargo_vehicles c WHERE c.facility_id = f AND c.storage_unit_id IS NOT NULL AND c.status IN ('in_yard','held','discharged')) x
     WHERE v.id = x.id;
    -- célula disputada: dois registros na mesma posição da faixa EXP-A1-02
    UPDATE cargo_vehicles SET yard_slot = 1 WHERE id = md5('ro-veh-exp-8')::uuid;
    INSERT INTO vehicle_events (tenant_id, facility_id, vehicle_id, event_type, occurred_at, source, storage_unit_id, from_unit_id, data)
    SELECT t, f, id, 'moved', now() - interval '2 hours', 'mobile', storage_unit_id, storage_unit_id, '{"slot":1,"fromSlot":2,"driver":"Pedro"}'::jsonb
      FROM cargo_vehicles WHERE id = md5('ro-veh-exp-8')::uuid;
    -- ocorrências
    INSERT INTO vehicle_troubles (tenant_id, facility_id, vehicle_id, kind, notes, source, reported_at, resolved_at, resolution) VALUES
     (t, f, md5('ro-veh-exp-10')::uuid, 'wont_start', 'Bateria descarregada; precisa de carga antes do embarque', 'mobile', now() - interval '5 hours', NULL, NULL),
     (t, f, md5('ro-veh-exp-20')::uuid, 'flat_tyre', 'Pneu traseiro esquerdo', 'mobile', now() - interval '3 hours', NULL, NULL),
     (t, f, md5('ro-veh-imp-5')::uuid, 'damaged', 'Para-choque dianteiro solto', 'web', now() - interval '2 days', NULL, NULL),
     (t, f, md5('ro-veh-imp-12')::uuid, 'wont_start', 'Não ligava na descarga', 'mobile', now() - interval '3 days', now() - interval '2 days', 'Bateria recarregada na área técnica'),
     (t, f, md5('ro-veh-imp-38')::uuid, 'no_key', 'Chave não veio com o veículo na descarga', 'mobile', now() - interval '3 days', NULL, NULL);
    INSERT INTO vehicle_events (tenant_id, facility_id, vehicle_id, event_type, occurred_at, source, data)
    SELECT t, f, vehicle_id, 'trouble', reported_at, source, jsonb_build_object('kind', kind, 'notes', notes) FROM vehicle_troubles WHERE facility_id = f;
    INSERT INTO vehicle_events (tenant_id, facility_id, vehicle_id, event_type, occurred_at, source, data)
    SELECT t, f, vehicle_id, 'trouble', resolved_at, 'web', jsonb_build_object('kind', kind, 'resolved', true, 'resolution', resolution) FROM vehicle_troubles WHERE facility_id = f AND resolved_at IS NOT NULL;
    UPDATE cargo_vehicles SET key_location = NULL WHERE id = md5('ro-veh-imp-38')::uuid;
    -- chave com a oficina (recibo de demonstração)
    INSERT INTO roro_key_receipts (id, tenant_id, facility_id, number, party_kind, party_name, party_doc, notes, created_by, created_at)
    VALUES (rc, t, f, 'CH-DEMO-0001', 'workshop', 'Auto Elétrica Porto', '12.345.678/0001-90', 'Revisão da central multimídia', 'eeeeeeee-0000-0000-0000-000000000030', now() - interval '6 hours');
    INSERT INTO roro_key_receipt_items (receipt_id, tenant_id, vehicle_id, key_count, key_tag, from_place)
    VALUES (rc, t, md5('ro-veh-imp-3')::uuid, 2, 'KT-I003', 'CLAV-2 · 3');
    UPDATE cargo_vehicles SET key_holder = 'Auto Elétrica Porto', key_holder_kind = 'workshop', key_out_at = now() - interval '6 hours', key_location = 'Auto Elétrica Porto'
     WHERE id = md5('ro-veh-imp-3')::uuid;
    INSERT INTO vehicle_events (tenant_id, facility_id, vehicle_id, event_type, occurred_at, user_id, source, data)
    VALUES (t, f, md5('ro-veh-imp-3')::uuid, 'key', now() - interval '6 hours', 'eeeeeeee-0000-0000-0000-000000000030', 'web',
            '{"action":"handed_over","from":"CLAV-2 · 3","to":"Auto Elétrica Porto","kind":"workshop","receipt":"CH-DEMO-0001","count":2}'::jsonb);
END $yard$;

-- Ro-Ro R4 (migração 034): vistoriadora, vistorias de descarga da GRAND MERIDIAN, uma com avarias e caso em reparo, um PDI em rascunho
--   vistoria@docka.dev   vistoriador PDI
DO $survey$
DECLARE t uuid := '11111111-1111-1111-1111-111111111111'; f uuid := 'f1111111-0000-0000-0000-000000000003';
        u uuid := 'eeeeeeee-0000-0000-0000-000000000032'; sup uuid := 'eeeeeeee-0000-0000-0000-000000000030';
        tpl uuid := '0e0e0000-0000-0000-0000-00000000aa01'; items jsonb; ok jsonb; i uuid; c uuid := md5('ro-case-demo-1')::uuid; n int;
BEGIN
    IF NOT EXISTS (SELECT 1 FROM facilities WHERE id = f) THEN RETURN; END IF;
    INSERT INTO users (id, tenant_id, name, email, status, locale, password_hash, password_changed_at)
    SELECT u, t, 'Lívia Castro (vistoriadora)', 'vistoria@docka.dev', 'active', 'pt-BR', password_hash, now() FROM users WHERE id = sup
    ON CONFLICT (id) DO UPDATE SET password_hash = EXCLUDED.password_hash, status = 'active';
    INSERT INTO user_roles (user_id, role_id, facility_id)
    SELECT u, r.id, f FROM roles r WHERE r.tenant_id IS NULL AND r.code = 'roro_surveyor'
       AND NOT EXISTS (SELECT 1 FROM user_roles ur WHERE ur.user_id = u AND ur.role_id = r.id);
    IF EXISTS (SELECT 1 FROM roro_inspections WHERE facility_id = f) THEN RETURN; END IF;

    SELECT x.items INTO items FROM roro_inspection_templates x WHERE x.id = tpl;
    ok := '{"exterior":"ok","glass":"ok","tyres":"ok","interior":"ok","keys":2,"marks":"ok"}'::jsonb;
    -- descarga: 8 sem avaria, aprovadas
    FOR n IN 1..9 LOOP
        CONTINUE WHEN n = 3;
        i := md5('ro-insp-dis-' || n)::uuid;
        INSERT INTO roro_inspections (id, tenant_id, facility_id, vehicle_id, number, moment, template_id, template_name, items, answers, status, inspector_id,
                                      started_at, submitted_at, reviewed_by, reviewed_at)
        VALUES (i, t, f, md5('ro-veh-imp-' || n)::uuid, 'VI-DEMO-' || lpad(n::text, 4, '0'), 'discharge', tpl, 'Checklist padrão', items,
                ok || jsonb_build_object('odometer', 8 + n), 'approved', u, now() - interval '3 days' + n * interval '4 minutes',
                now() - interval '3 days' + n * interval '4 minutes' + interval '3 minutes', sup, now() - interval '2 days');
        INSERT INTO vehicle_events (tenant_id, facility_id, vehicle_id, event_type, occurred_at, user_id, source, data)
        VALUES (t, f, md5('ro-veh-imp-' || n)::uuid, 'inspected', now() - interval '3 days' + n * interval '4 minutes' + interval '3 minutes', u, 'mobile',
                jsonb_build_object('number', 'VI-DEMO-' || lpad(n::text, 4, '0'), 'moment', 'discharge', 'damages', 0, 'status', 'submitted'));
    END LOOP;
    -- descarga com avarias (o BYD já bloqueado por avaria), aguardando revisão
    i := md5('ro-insp-dis-3')::uuid;
    INSERT INTO roro_inspections (id, tenant_id, facility_id, vehicle_id, number, moment, template_id, template_name, items, answers, status, inspector_id,
                                  started_at, submitted_at, driver_name, hold_applied)
    VALUES (i, t, f, md5('ro-veh-imp-3')::uuid, 'VI-DEMO-0003', 'discharge', tpl, 'Checklist padrão', items,
            ok || '{"exterior":"damage","glass":"damage","odometer":14,"marks":"missing","marks_note":"Etiqueta do para-brisa ausente"}'::jsonb,
            'submitted', u, now() - interval '3 days', now() - interval '3 days' + interval '6 minutes', 'Marcos Silva', true);
    INSERT INTO roro_damage_cases (id, tenant_id, facility_id, vehicle_id, number, status, description, repair, parts, opened_by, opened_at, repair_started_at)
    VALUES (c, t, f, md5('ro-veh-imp-3')::uuid, 'AV-DEMO-0001', 'in_repair', 'Funilaria na porta dianteira esquerda e troca do farol',
            'Desamassar e pintar a porta; farol encomendado', '[{"code":"BYD-HL-0217","description":"Farol dianteiro esquerdo","qty":1}]'::jsonb,
            sup, now() - interval '2 days', now() - interval '1 day');
    INSERT INTO roro_inspection_damages (tenant_id, inspection_id, vehicle_id, area_code, type_code, severity_code, size_cm, notes, case_id) VALUES
     (t, i, md5('ro-veh-imp-3')::uuid, '05', '01', '3', 12, 'Amassado na altura da maçaneta', c),
     (t, i, md5('ro-veh-imp-3')::uuid, '17', '05', '2', 5, 'Trinca na lente do farol esquerdo', c),
     (t, i, md5('ro-veh-imp-3')::uuid, '12', '02', '1', 2, NULL, NULL);
    INSERT INTO vehicle_events (tenant_id, facility_id, vehicle_id, event_type, occurred_at, user_id, source, data) VALUES
     (t, f, md5('ro-veh-imp-3')::uuid, 'inspected', now() - interval '3 days' + interval '6 minutes', u, 'mobile',
      '{"number":"VI-DEMO-0003","moment":"discharge","damages":3,"status":"submitted"}'::jsonb),
     (t, f, md5('ro-veh-imp-3')::uuid, 'repair', now() - interval '2 days', sup, 'web', '{"action":"opened","number":"AV-DEMO-0001"}'::jsonb),
     (t, f, md5('ro-veh-imp-3')::uuid, 'repair', now() - interval '1 day', sup, 'web', '{"action":"in_repair","number":"AV-DEMO-0001"}'::jsonb);
    -- PDI de exportação em rascunho
    INSERT INTO roro_inspections (id, tenant_id, facility_id, vehicle_id, number, moment, template_id, template_name, items, answers, status, inspector_id, started_at)
    VALUES (md5('ro-insp-pdi-1')::uuid, t, f, md5('ro-veh-exp-1')::uuid, 'VI-DEMO-0101', 'pdi', tpl, 'Checklist padrão', items,
            '{"exterior":"ok","glass":"ok","keys":2}'::jsonb, 'draft', u, now() - interval '20 minutes');
END $survey$;

-- Ro-Ro R6 (migração 035): gate do terminal de veículos, janelas de cegonha no SAV e duas cegonhas da Rodolog Sul
--   cegonha@docka.dev: usuário da Rodolog Sul que agenda as cegonhas no STS03
DO $cegonha$
DECLARE t uuid := '11111111-1111-1111-1111-111111111111'; f uuid := 'f1111111-0000-0000-0000-000000000003';
        rod uuid; drv uuid := 'd0000000-0000-0000-0000-000000000022'; cav uuid := 'e0000000-0000-0000-0000-000000000021';
        s_out uuid; s_in uuid; a uuid; n int; day text;
BEGIN
    IF NOT EXISTS (SELECT 1 FROM facilities WHERE id = f) THEN RETURN; END IF;
    SELECT id INTO rod FROM companies WHERE tenant_id = t AND company_type = 'trucking' AND cnpj = '45120378000167';
    INSERT INTO facility_areas (id, tenant_id, facility_id, code, name, area_type, lanes, status) VALUES
     (md5('sts03-gate-in')::uuid,  t, f, 'GATE-V-IN',  'Gate de veículos · entrada', 'gate_in',  2, 'available'),
     (md5('sts03-gate-out')::uuid, t, f, 'GATE-V-OUT', 'Gate de veículos · saída',   'gate_out', 2, 'available')
    ON CONFLICT (id) DO NOTHING;
    INSERT INTO slot_templates (id, tenant_id, facility_id, operation_type_id, weekdays, start_time, end_time, slot_minutes, capacity, priority_reserved, valid_from)
    SELECT md5('sts03-slot-' || o.code)::uuid, t, f, o.id, '{0,1,2,3,4,5,6}', '06:00', '22:00', 60, 4, 0, current_date - 30
      FROM operation_types o WHERE o.tenant_id = t AND o.code IN ('VEHICLE_IN', 'VEHICLE_OUT')
    ON CONFLICT (id) DO NOTHING;
    PERFORM sync_time_slots(f, current_date, current_date + 30);
    -- a Rodolog Sul agenda as cegonhas no terminal de veículos com um usuário próprio (cegonha@docka.dev)
    IF rod IS NULL THEN RETURN; END IF;
    INSERT INTO users (id, tenant_id, company_id, user_type, name, email, status, locale, password_hash, password_changed_at)
    VALUES ('eeeeeeee-0000-0000-0000-000000000040', t, rod, 'carrier', 'Marcos Lima (Rodolog Sul · cegonhas)', 'cegonha@docka.dev', 'active', 'pt-BR',
            '$argon2id$v=19$m=65536,t=3,p=4$Tb66EHlwNwTp461NIFScWw$b4/UAfCIjur7+ZgHO+Q3PjVypGEANxM3VNArKP55YIQ', now())
    ON CONFLICT (id) DO UPDATE SET company_id = EXCLUDED.company_id, status = 'active', failed_attempts = 0, locked_until = NULL;
    INSERT INTO user_roles (user_id, role_id, facility_id)
    SELECT 'eeeeeeee-0000-0000-0000-000000000040', r.id, f FROM roles r WHERE r.tenant_id IS NULL AND r.code = 'carrier_admin'
       AND NOT EXISTS (SELECT 1 FROM user_roles ur WHERE ur.user_id = 'eeeeeeee-0000-0000-0000-000000000040' AND ur.role_id = r.id);
    -- três BYD desembaraçados (DI registrada) para a retirada
    UPDATE cargo_vehicles SET customs_released = true, customs_doc_number = '26/0042' || lpad(g::text, 3, '0')
      FROM generate_series(20, 22) g WHERE id = md5('ro-veh-imp-' || g)::uuid AND NOT customs_released;
    UPDATE vehicle_holds h SET released_at = now() - interval '1 day', release_doc_type = 'DI', release_doc_number = '26/0042' || lpad(g::text, 3, '0'),
           release_notes = 'Desembaraço registrado'
      FROM generate_series(20, 22) g WHERE h.vehicle_id = md5('ro-veh-imp-' || g)::uuid AND h.hold_type = 'customs' AND h.released_at IS NULL;

    -- cegonhas do dia (o seed roda todo dia: a de ontem que não veio vira no-show e entra uma nova)
    UPDATE appointments SET status = 'no_show', no_show_at = now()
     WHERE facility_id = f AND reference LIKE 'AG-RR%' AND status IN ('confirmed', 'requested') AND slot_id IN (SELECT id FROM time_slots WHERE upper(period) < now());
    IF EXISTS (SELECT 1 FROM appointments x JOIN time_slots s ON s.id = x.slot_id WHERE x.facility_id = f AND x.reference LIKE 'AG-RR%' AND upper(s.period) >= now()) THEN RETURN; END IF;
    day := to_char(now() AT TIME ZONE 'America/Sao_Paulo', 'MMDD');
    SELECT s.id INTO s_out FROM time_slots s JOIN operation_types o ON o.id = s.operation_type_id
     WHERE s.facility_id = f AND o.code = 'VEHICLE_OUT' AND lower(s.period) >= now() + interval '30 minutes' ORDER BY lower(s.period) LIMIT 1;
    SELECT s.id INTO s_in FROM time_slots s JOIN operation_types o ON o.id = s.operation_type_id
     WHERE s.facility_id = f AND o.code = 'VEHICLE_IN' AND lower(s.period) >= now() + interval '2 hours' ORDER BY lower(s.period) LIMIT 1;
    IF s_out IS NULL OR s_in IS NULL OR rod IS NULL THEN RETURN; END IF;
    -- retirada de importação: 3 BYD
    a := md5('ro-cegonha-out-' || day)::uuid;
    INSERT INTO appointments (id, tenant_id, facility_id, slot_id, reference, company_id, driver_id, vehicle_id, status, qr_token, qr_sent_at, created_via, created_by)
    VALUES (a, t, f, s_out, 'AG-RR' || day || 'S', rod, drv, cav, 'confirmed', encode(digest('rr-out-' || day, 'sha256'), 'hex'), now(), 'operator', 'eeeeeeee-0000-0000-0000-000000000030');
    INSERT INTO appointment_items (tenant_id, appointment_id, operation_type_id, item_kind, cargo_description, packages)
    SELECT t, a, o.id, 'vehicle', '3 veículos Ro-Ro', 3 FROM operation_types o WHERE o.tenant_id = t AND o.code = 'VEHICLE_OUT';
    INSERT INTO carrier_load_items (tenant_id, appointment_id, cargo_vehicle_id, direction, status, seq)
    SELECT t, a, md5('ro-veh-imp-' || g)::uuid, 'load', 'pending', g - 19 FROM generate_series(20, 22) g;
    -- entrega de exportação: 4 VW esperados
    a := md5('ro-cegonha-in-' || day)::uuid;
    INSERT INTO appointments (id, tenant_id, facility_id, slot_id, reference, company_id, driver_id, vehicle_id, status, qr_token, qr_sent_at, created_via, created_by)
    VALUES (a, t, f, s_in, 'AG-RR' || day || 'E', rod, drv, cav, 'confirmed', encode(digest('rr-in-' || day, 'sha256'), 'hex'), now(), 'operator', 'eeeeeeee-0000-0000-0000-000000000030');
    INSERT INTO appointment_items (tenant_id, appointment_id, operation_type_id, item_kind, cargo_description, packages)
    SELECT t, a, o.id, 'vehicle', '4 veículos Ro-Ro', 4 FROM operation_types o WHERE o.tenant_id = t AND o.code = 'VEHICLE_IN';
    INSERT INTO carrier_load_items (tenant_id, appointment_id, cargo_vehicle_id, direction, status, seq)
    SELECT t, a, md5('ro-veh-exp-' || g)::uuid, 'unload', 'pending', g - 59
      FROM generate_series(60, 63) g WHERE EXISTS (SELECT 1 FROM cargo_vehicles WHERE id = md5('ro-veh-exp-' || g)::uuid AND status = 'expected');
END $cegonha$;

-- Ro-Ro R7 (migração 036): serviços EPC/VPC, lavagem e BMSB; inventário de apoio e habilitações
--   vpc@docka.dev              operador de pátio / VPC (executa as ordens)
--   fitossanitario@docka.dev   fiscal fitossanitário (libera o BMSB)
--   seis veículos para Melbourne e Auckland no AUTO EAGLE, com o BMSB em situações diferentes (prazos refeitos a cada carga do seed)
DO $servicos$
DECLARE t uuid := '11111111-1111-1111-1111-111111111111'; f uuid := 'f1111111-0000-0000-0000-000000000003';
        sup uuid := 'eeeeeeee-0000-0000-0000-000000000030'; vpc uuid := 'eeeeeeee-0000-0000-0000-000000000041'; fito uuid := 'eeeeeeee-0000-0000-0000-000000000042';
        base record; k int; o uuid; yy text := to_char(now(), 'YY');
BEGIN
    IF NOT EXISTS (SELECT 1 FROM facilities WHERE id = f) OR NOT EXISTS (SELECT 1 FROM users WHERE id = sup) THEN RETURN; END IF;
    INSERT INTO users (id, tenant_id, name, email, status, locale, password_hash, password_changed_at)
    SELECT x.id, t, x.name, x.email, 'active', 'pt-BR', u.password_hash, now() FROM users u,
           (VALUES (vpc, 'Diego Ramos (pátio / VPC)', 'vpc@docka.dev'), (fito, 'Helena Prado (fiscal fitossanitária)', 'fitossanitario@docka.dev')) x(id, name, email)
     WHERE u.id = sup
    ON CONFLICT (id) DO UPDATE SET password_hash = EXCLUDED.password_hash, status = 'active';
    INSERT INTO user_roles (user_id, role_id, facility_id)
    SELECT x.u, r.id, f FROM roles r JOIN (VALUES (vpc, 'roro_vpc'), (fito, 'roro_phyto')) x(u, code) ON r.code = x.code AND r.tenant_id IS NULL
     WHERE NOT EXISTS (SELECT 1 FROM user_roles ur WHERE ur.user_id = x.u AND ur.role_id = r.id);

    -- seis exportações para a Oceania (5 carros para Melbourne, uma colheitadeira para Auckland)
    SELECT vessel_visit_id, owner_company_id, shipping_line_id INTO base FROM cargo_vehicles WHERE id = md5('ro-veh-exp-1')::uuid;
    IF base IS NULL THEN RETURN; END IF;
    FOR k IN 1..5 LOOP
        INSERT INTO cargo_vehicles (id, tenant_id, facility_id, vin, brand, model, color, unit_type, length_m, width_m, height_m, weight_t, ceu, flow,
                                    vessel_visit_id, pol_unlocode, pod_unlocode, bl_booking, owner_company_id, shipper_company_id, shipping_line_id, free_days,
                                    key_tag, key_location, key_count, storage_unit_id, status, arrived_at, created_at)
        VALUES (md5('ro-veh-oce-' || k)::uuid, t, f, pg_temp.vin_fix('9BWDB45U0SP' || lpad((400100 + k)::text, 6, '0')), 'Volkswagen', 'Amarok V6',
                (ARRAY['Branco Cristal','Prata Sirius','Preto Ninja','Cinza Platinum','Azul Biscay'])[k], 'car', 5.35, 1.94, 1.83, 2.2,
                round((5.35 * 1.94 / (4.125 * 1.55))::numeric, 2), 'export', base.vessel_visit_id, 'BRSSZ', 'AUMEL', 'BKAUES031-AU', base.owner_company_id,
                base.owner_company_id, base.shipping_line_id, 7, 'KT-AU' || k, 'Claviculário 1 · gancho AU' || k, 2, md5('ro-EXP-A2-05')::uuid, 'in_yard',
                now() - interval '3 days', now() - interval '6 days')
        ON CONFLICT DO NOTHING;
    END LOOP;
    INSERT INTO cargo_vehicles (id, tenant_id, facility_id, vin, temp_id, brand, model, unit_type, length_m, width_m, height_m, weight_t, ceu, flow, vessel_visit_id,
                                pol_unlocode, pod_unlocode, bl_booking, owner_company_id, shipper_company_id, shipping_line_id, free_days, no_key, storage_unit_id, status, arrived_at, created_at)
    VALUES (md5('ro-veh-oce-6')::uuid, t, f, 'MAQ-2026-0006', true, 'Agrícola', 'Colheitadeira S790', 'high_heavy', 11.1, 3.6, 3.95, 17.2, round((11.1 * 3.6 / (4.125 * 1.55))::numeric, 2),
            'export', base.vessel_visit_id, 'BRSSZ', 'NZAKL', 'BKAUES031-NZ', base.owner_company_id, base.owner_company_id, base.shipping_line_id, 7, true,
            md5('ro-EXP-B1-02')::uuid, 'in_yard', now() - interval '2 days', now() - interval '6 days')
    ON CONFLICT DO NOTHING;

    -- BMSB: 1 válido e liberado, 2 tratado aguardando o fiscal, 3 em estufa agora, 4 vencido, 5 e 6 sem tratamento
    FOR k IN 1..4 LOOP
        o := md5('ro-svc-bmsb-' || k)::uuid;
        INSERT INTO roro_service_orders (id, tenant_id, facility_id, number, kind, vehicle_id, client_company_id, status, bmsb_method, regulation,
                                         treated_at, valid_until, done_at, phyto_released_at, phyto_released_by, certificate_no, requested_by, created_at)
        VALUES (o, t, f, 'OS' || yy || '-90010' || k, 'bmsb', md5('ro-veh-oce-' || k)::uuid, base.owner_company_id,
                CASE k WHEN 3 THEN 'in_progress' ELSE 'done' END, 'heat', 'dawr_au',
                CASE k WHEN 1 THEN now() - interval '20 hours' WHEN 2 THEN now() - interval '6 hours' WHEN 4 THEN now() - interval '6 days' END,
                CASE k WHEN 1 THEN now() + interval '100 hours' WHEN 2 THEN now() + interval '114 hours' WHEN 4 THEN now() - interval '1 day' END,
                CASE k WHEN 1 THEN now() - interval '20 hours' WHEN 2 THEN now() - interval '6 hours' WHEN 4 THEN now() - interval '6 days' END,
                CASE k WHEN 1 THEN now() - interval '18 hours' END, CASE k WHEN 1 THEN fito END, CASE k WHEN 1 THEN 'MAPA-PH-' || yy || '-0418' END,
                sup, now() - interval '2 days')
        ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status, treated_at = EXCLUDED.treated_at, valid_until = EXCLUDED.valid_until, done_at = EXCLUDED.done_at,
                                       phyto_released_at = EXCLUDED.phyto_released_at, certificate_no = EXCLUDED.certificate_no, cancelled_at = NULL, cancel_reason = NULL
            WHERE roro_service_orders.status <> 'cancelled' OR roro_service_orders.cancel_reason LIKE 'e2e%';
        INSERT INTO roro_service_steps (tenant_id, order_id, seq, service, status, started_at, finished_at, started_by, finished_by)
        VALUES (t, o, 1, 'bmsb_heat', CASE k WHEN 3 THEN 'in_progress' ELSE 'done' END,
                CASE k WHEN 1 THEN now() - interval '24 hours' WHEN 2 THEN now() - interval '10 hours' WHEN 3 THEN now() - interval '2 hours' ELSE now() - interval '6 days 4 hours' END,
                CASE k WHEN 1 THEN now() - interval '20 hours' WHEN 2 THEN now() - interval '6 hours' WHEN 4 THEN now() - interval '6 days' END, vpc, CASE WHEN k <> 3 THEN vpc END)
        ON CONFLICT (order_id, seq) DO UPDATE SET status = EXCLUDED.status, started_at = EXCLUDED.started_at, finished_at = EXCLUDED.finished_at;
    END LOOP;

    IF EXISTS (SELECT 1 FROM roro_service_orders WHERE id = md5('ro-svc-epc-1')::uuid) THEN RETURN; END IF;
    -- EPC: preservação + acessórios + homologação em andamento; recarga EV + pneus pendente
    INSERT INTO roro_service_orders (id, tenant_id, facility_id, number, kind, vehicle_id, client_company_id, client_ref, status, due_at, requested_by, created_at)
    VALUES (md5('ro-svc-epc-1')::uuid, t, f, 'OS' || yy || '-900201', 'epc', md5('ro-veh-exp-2')::uuid, base.owner_company_id, 'PO-4471', 'in_progress', now() + interval '1 day', sup, now() - interval '1 day'),
           (md5('ro-svc-epc-2')::uuid, t, f, 'OS' || yy || '-900202', 'epc', md5('ro-veh-exp-7')::uuid, base.owner_company_id, 'PO-4472', 'pending', now() + interval '2 days', sup, now() - interval '3 hours');
    INSERT INTO roro_service_steps (tenant_id, order_id, seq, service, status, started_at, finished_at, started_by, finished_by) VALUES
     (t, md5('ro-svc-epc-1')::uuid, 1, 'preservation', 'done', now() - interval '20 hours', now() - interval '19 hours', vpc, vpc),
     (t, md5('ro-svc-epc-1')::uuid, 2, 'accessorization', 'in_progress', now() - interval '1 hour', NULL, vpc, NULL),
     (t, md5('ro-svc-epc-1')::uuid, 3, 'homologation', 'pending', NULL, NULL, NULL, NULL),
     (t, md5('ro-svc-epc-2')::uuid, 1, 'ev_charge', 'pending', NULL, NULL, NULL, NULL),
     (t, md5('ro-svc-epc-2')::uuid, 2, 'tire_change', 'pending', NULL, NULL, NULL, NULL);
    -- lavagem: uma esperando autorização do cliente (fora da norma), uma concluída
    INSERT INTO roro_service_orders (id, tenant_id, facility_id, number, kind, vehicle_id, client_company_id, status, wash_type, dest_compliance, auth_requested_at,
                                     notes, done_at, requested_by, created_at)
    VALUES (md5('ro-svc-wash-1')::uuid, t, f, 'OS' || yy || '-900301', 'wash', md5('ro-veh-oce-5')::uuid, base.owner_company_id, 'awaiting_auth', 'car_wash', 'non_compliant',
            now() - interval '2 hours', 'Barro nas caixas de roda', NULL, sup, now() - interval '2 hours'),
           (md5('ro-svc-wash-2')::uuid, t, f, 'OS' || yy || '-900302', 'wash', md5('ro-veh-oce-6')::uuid, base.owner_company_id, 'done', 'high_pressure', 'non_compliant',
            now() - interval '2 days', 'Restos de palha na plataforma', now() - interval '1 day', sup, now() - interval '2 days');
    UPDATE roro_service_orders SET auth_by_name = 'Carla Menezes', auth_channel = 'email', auth_at = now() - interval '47 hours' WHERE id = md5('ro-svc-wash-2')::uuid;
    INSERT INTO roro_service_steps (tenant_id, order_id, seq, service, status, started_at, finished_at, started_by, finished_by) VALUES
     (t, md5('ro-svc-wash-1')::uuid, 1, 'wash', 'pending', NULL, NULL, NULL, NULL),
     (t, md5('ro-svc-wash-2')::uuid, 1, 'wash', 'done', now() - interval '26 hours', now() - interval '1 day', vpc, vpc);
    PERFORM setval('roro_service_seq', greatest((SELECT last_value FROM roro_service_seq), 10));

    -- inventário de apoio
    INSERT INTO roro_support_assets (tenant_id, facility_id, kind, code, name, unit, qty, min_qty, status, holder, holder_at) VALUES
     (t, f, 'jump_start', 'BOOST-01', 'Booster de partida 12 V', NULL, 1, NULL, 'in_use', 'Diego Ramos', now() - interval '40 minutes'),
     (t, f, 'jump_start', 'BOOST-02', 'Booster de partida 12 V', NULL, 1, NULL, 'available', NULL, NULL),
     (t, f, 'jump_start', 'BOOST-03', 'Booster de partida 24 V (pesados)', NULL, 1, NULL, 'maintenance', NULL, now() - interval '3 days'),
     (t, f, 'tool', 'TORQ-01', 'Torquímetro 40–200 N·m', NULL, 1, NULL, 'available', NULL, NULL),
     (t, f, 'tool', 'CARR-EV-01', 'Carregador portátil EV 22 kW', NULL, 1, NULL, 'available', NULL, NULL),
     (t, f, 'consumable', 'FLUID-FILM', 'Fluid Film (preservação)', 'L', 46, 20, 'available', NULL, NULL),
     (t, f, 'consumable', 'CAPA-BANCO', 'Capa plástica de banco', 'un', 8, 50, 'available', NULL, NULL),
     (t, f, 'consumable', 'TAPETE-PAP', 'Tapete de papel', 'un', 320, 100, 'available', NULL, NULL)
    ON CONFLICT (facility_id, code) DO NOTHING;
    INSERT INTO roro_asset_moves (tenant_id, asset_id, kind, qty, party, reason, user_id, at)
    SELECT t, a.id, x.kind, x.qty, x.party, x.reason, sup, now() - x.ago FROM roro_support_assets a JOIN (VALUES
       ('BOOST-01', 'checkout', NULL::numeric, 'Diego Ramos', 'Amarok sem bateria na faixa EXP-A2-05', interval '40 minutes'),
       ('BOOST-03', 'maintenance', NULL, NULL, 'Cabo positivo danificado', interval '3 days'),
       ('FLUID-FILM', 'in', 60, NULL, 'Saldo inicial', interval '10 days'),
       ('FLUID-FILM', 'out', 14, NULL, 'Preservação OS' || yy || '-900201', interval '19 hours'),
       ('CAPA-BANCO', 'in', 8, NULL, 'Saldo inicial', interval '10 days')) x(code, kind, qty, party, reason, ago) ON a.code = x.code AND a.facility_id = f;

    -- habilitações (uma vencida, uma vencendo)
    INSERT INTO roro_certifications (tenant_id, facility_id, person_name, person_doc, user_id, competence, document_no, issued_on, valid_until) VALUES
     (t, f, 'Diego Ramos', NULL, vpc, 'yard_driver', 'HAB-PAT-0112', current_date - 300, current_date + 430),
     (t, f, 'Diego Ramos', NULL, vpc, 'ev_handling', 'NR10-EV-2291', current_date - 200, current_date + 18),
     (t, f, 'Marcos Teixeira', '123.456.789-00', NULL, 'ramp_driver', 'HAB-RMP-0457', current_date - 720, current_date - 5),
     (t, f, 'Paulo Henrique Souza', NULL, NULL, 'ramp_driver', 'HAB-RMP-0458', current_date - 100, current_date + 265),
     (t, f, 'Ana Beatriz Lima', NULL, NULL, 'lashing', 'LSH-0031', current_date - 60, current_date + 670),
     (t, f, 'Rogério Nunes', NULL, NULL, 'fumigation', 'MAPA-FUM-118', current_date - 400, current_date + 330),
     (t, f, 'Lívia Castro', NULL, 'eeeeeeee-0000-0000-0000-000000000032', 'pdi_surveyor', 'PDI-AIAG-77', current_date - 150, current_date + 580);
END $servicos$;

-- Ro-Ro R8 (migração 037): um lote de importação antigo para a apuração de quantidades
--   GRME117-BL7 (escala GRME117N): 6 BYD descarregados há 16 dias, 10 free days; 3 já retirados há 3 dias (o seed refaz as datas a cada carga)
DO $faturamento$
DECLARE t uuid := '11111111-1111-1111-1111-111111111111'; f uuid := 'f1111111-0000-0000-0000-000000000003'; base record; k int; vid uuid;
BEGIN
    IF NOT EXISTS (SELECT 1 FROM facilities WHERE id = f) THEN RETURN; END IF;
    SELECT vessel_visit_id, consignee_company_id, owner_company_id, shipping_line_id, storage_unit_id INTO base FROM cargo_vehicles WHERE id = md5('ro-veh-imp-1')::uuid;
    IF base IS NULL THEN RETURN; END IF;
    IF EXISTS (SELECT 1 FROM roro_charge_items i JOIN cargo_vehicles v ON v.id = i.vehicle_id WHERE v.bl_booking = 'GRME117-BL7' AND i.active) THEN RETURN; END IF;
    -- escala anterior do GRAND MERIDIAN (o lote não pode entrar na escala atual, que a rampa confere)
    INSERT INTO vessel_visits (id, tenant_id, facility_id, vessel_id, visit_ref, classification, shipping_line_id, voyage_in, voyage_out, phase, eta, etd, ata, atd)
    SELECT '7e000000-0000-0000-0000-000000000303', t, f, vessel_id, 'GRME117N', 'deepsea', shipping_line_id, '117N', '117S', 'departed',
           now() - interval '17 days', now() - interval '16 days', now() - interval '17 days', now() - interval '16 days'
      FROM vessel_visits WHERE id = base.vessel_visit_id
    ON CONFLICT (id) DO UPDATE SET eta = EXCLUDED.eta, etd = EXCLUDED.etd, ata = EXCLUDED.ata, atd = EXCLUDED.atd;
    base.vessel_visit_id := '7e000000-0000-0000-0000-000000000303';
    FOR k IN 1..6 LOOP
        vid := md5('ro-veh-bill-' || k)::uuid;
        INSERT INTO cargo_vehicles (id, tenant_id, facility_id, vin, brand, model, color, unit_type, length_m, width_m, height_m, weight_t, ceu, flow,
                                    vessel_visit_id, pol_unlocode, pod_unlocode, bl_booking, owner_company_id, consignee_company_id, shipping_line_id, free_days,
                                    key_tag, key_count, storage_unit_id, status, customs_released, arrived_at, departed_at, created_at)
        VALUES (vid, t, f, pg_temp.vin_fix('LGXCE4CB0SG' || lpad((700100 + k)::text, 6, '0')), 'BYD', 'Song Plus DM-i', (ARRAY['Branco','Cinza','Preto'])[1 + k % 3], 'car',
                4.78, 1.89, 1.68, 1.9, round((4.78 * 1.89 / (4.125 * 1.55))::numeric, 2), 'import', base.vessel_visit_id, 'CNSHA', 'BRSSZ', 'GRME117-BL7',
                base.owner_company_id, base.consignee_company_id, base.shipping_line_id, 10, 'KT-B7' || k, 2, CASE WHEN k > 3 THEN base.storage_unit_id END,
                CASE WHEN k > 3 THEN 'in_yard' ELSE 'delivered' END, true, now() - interval '16 days', CASE WHEN k <= 3 THEN now() - interval '3 days' END, now() - interval '20 days')
        ON CONFLICT (id) DO UPDATE SET arrived_at = EXCLUDED.arrived_at, departed_at = EXCLUDED.departed_at, status = EXCLUDED.status, storage_unit_id = EXCLUDED.storage_unit_id,
                                       vessel_visit_id = EXCLUDED.vessel_visit_id;
        IF NOT EXISTS (SELECT 1 FROM vehicle_events WHERE vehicle_id = vid AND event_type = 'discharged') THEN
            INSERT INTO vehicle_events (tenant_id, facility_id, vehicle_id, event_type, occurred_at, source, data)
            VALUES (t, f, vid, 'discharged', now() - interval '16 days', 'system', '{"note":"seed R8"}');
            IF k <= 3 THEN
                INSERT INTO vehicle_events (tenant_id, facility_id, vehicle_id, event_type, occurred_at, source, data)
                VALUES (t, f, vid, 'delivered', now() - interval '3 days', 'gate', '{"note":"seed R8"}');
            END IF;
        END IF;
    END LOOP;
END $faturamento$;
