-- =====================================================================
--  Docka – migração 024: tabela NCM e cadastro de mercadorias
--  Aplica-se sobre 001 a 023. Rodar como postgres (superusuário).
--
--  ncm_codes      a Nomenclatura Comum do Mercosul, igual à tabela oficial do Classif (Siscomex):
--                 capítulos (2 dígitos), posições (4), subposições (5 e 6), itens (7) e subitens (8).
--                 Só os subitens (8 dígitos) podem ser usados numa mercadoria. A tabela é a mesma para
--                 todos os clientes do Docka e só muda pela importação do arquivo oficial.
--  ncm_imports    histórico das importações (quem, quando, arquivo, data da tabela, quantos códigos).
--  products       o cadastro de produtos vira o cadastro de MERCADORIAS: descrição comercial,
--                 cliente dono, carga refrigerada e anuências (MAPA, Anvisa, Exército…).
-- =====================================================================
BEGIN;

DO $$
BEGIN
    IF to_regclass('public.ncm_codes') IS NOT NULL THEN
        RAISE EXCEPTION 'A migração 024 já foi aplicada neste banco. Não é preciso rodar de novo.';
    END IF;
    IF to_regclass('public.warehouse_layouts') IS NULL THEN
        RAISE EXCEPTION 'Aplique antes a migração 023.';
    END IF;
END $$;

-- ---------------------------------------------------------------------
-- 1. Tabela NCM (sem cliente: vale para todos)
-- ---------------------------------------------------------------------
CREATE TABLE ncm_codes (
    code         varchar(8) PRIMARY KEY CHECK (code ~ '^[0-9]{2,8}$'),
    level        smallint NOT NULL CHECK (level BETWEEN 2 AND 8),   -- = quantidade de dígitos
    parent       varchar(8),                                       -- nível de cima (sem FK: a importação grava em qualquer ordem)
    description  text NOT NULL,                                    -- texto do próprio nível ("Outros")
    full_text    text NOT NULL,                                    -- caminho completo: capítulo › posição › … › subitem
    search       text NOT NULL,                                    -- full_text sem acento e minúsculo (busca)
    start_date   date,
    end_date     date,                                             -- preenchido quando o código deixa de valer
    legal_act    text,                                             -- ato legal de criação (ex.: Res Gecex 272/2021)
    source       text NOT NULL DEFAULT 'classif' CHECK (source IN ('classif','csv')),
    updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ncm_codes_parent ON ncm_codes (parent);
CREATE INDEX ncm_codes_level ON ncm_codes (level) WHERE level = 8;

CREATE TABLE ncm_imports (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id    uuid REFERENCES tenants(id),       -- de quem importou (a tabela vale para todos)
    user_id      uuid REFERENCES users(id),
    file_name    text,
    table_date   text,                              -- "Data_Ultima_Atualizacao_NCM" do arquivo, quando vier
    legal_act    text,                              -- "Ato" do arquivo, quando vier
    total        integer NOT NULL,
    added        integer NOT NULL,
    changed      integer NOT NULL,
    expired      integer NOT NULL,                  -- códigos que sumiram da tabela (só em arquivo completo)
    full_table   boolean NOT NULL,
    imported_at  timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT, UPDATE ON ncm_codes, ncm_imports TO app_runtime;
GRANT SELECT ON ncm_codes, ncm_imports TO app_readonly;

-- ---------------------------------------------------------------------
-- 2. Mercadorias (tabela products)
-- ---------------------------------------------------------------------
ALTER TABLE products
    ADD COLUMN description       text,                                   -- descrição comercial / detalhada
    ADD COLUMN owner_company_id  uuid REFERENCES companies(id),          -- cliente dono (vazio = geral)
    ADD COLUMN needs_cold        boolean NOT NULL DEFAULT false,
    ADD COLUMN temp_min          numeric(4,1),
    ADD COLUMN temp_max          numeric(4,1),
    ADD COLUMN licenses          text[] NOT NULL DEFAULT '{}',           -- anuências exigidas
    ADD CONSTRAINT products_licenses_check CHECK (licenses <@ ARRAY['mapa','anvisa','exercito','ibama','inmetro','cnen','policia_federal','ancine']::text[]),
    ADD CONSTRAINT products_temp_check CHECK (temp_min IS NULL OR temp_max IS NULL OR temp_min <= temp_max),
    ADD CONSTRAINT products_ncm_digits CHECK (ncm IS NULL OR ncm ~ '^[0-9]{8}$');

-- ---------------------------------------------------------------------
-- 3. Permissão: importar a tabela NCM oficial (afeta todos os clientes do Docka)
-- ---------------------------------------------------------------------
INSERT INTO permissions (code, module, description, description_i18n) VALUES
 ('ncm.import', 'cadastros', 'Importar a tabela NCM oficial (Classif/Siscomex)',
  '{"pt-BR":"Importar a tabela NCM oficial (Classif/Siscomex)","es":"Importar la tabla NCM oficial (Classif/Siscomex)","en":"Import the official NCM table (Classif/Siscomex)"}');
INSERT INTO role_permissions (role_id, permission_code)
SELECT r.id, 'ncm.import' FROM roles r WHERE r.tenant_id IS NULL AND r.code = 'admin';

COMMIT;
