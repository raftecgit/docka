'use client';

import dynamic from 'next/dynamic';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import type { LayoutArea, LayoutOccupancy, LayoutSaved, WarehouseLayout } from '@docka/shared';
import { ApiFailure, apiRequest } from '@/lib/api';
import { errorCode, useLoader, useToast, useTr } from '@/components/registry/hooks';
import Editor2D from './Editor2D';
import type { LayoutDoc } from './model';
import type { ColorMode } from './View3D';

// o 3D (three.js) só carrega quando a pessoa abre "Visualizar"
const View3D = dynamic(() => import('./View3D'), { ssr: false, loading: () => <div className="ly-3d ly-3d--loading">…</div> });

type Mode = 'build' | 'view';
const toDoc = (l: WarehouseLayout): LayoutDoc => ({ width: l.width, depth: l.depth, height: l.height, elements: l.elements, flows: l.flows });

/**
 * Armazém › Layout 3D: desenhar o armazém (2D) e ver em 3D com as cargas reais.
 * Salvar aplica o desenho à estrutura: cria os endereços das prateleiras e áreas de chão e as docas.
 */
export default function LayoutScreen({ defaultFacilityId }: { defaultFacilityId: string | null }) {
  const t = useTranslations('layout');
  const tAll = useTranslations();
  const locale = useLocale();
  const fmt = useFormatter();
  const tr = useTr();
  const [toast, showToast] = useToast();
  const facilities = useLoader<{ id: string; label: string }[]>(() => apiRequest(locale, '/warehouse/facilities'), [locale]);
  const [facilityId, setFacilityId] = useState(defaultFacilityId ?? '');
  useEffect(() => {
    const list = facilities.data;
    if (list?.length && !list.some((f) => f.id === facilityId)) setFacilityId(list[0].id);
  }, [facilities.data, facilityId]);
  const areas = useLoader<LayoutArea[]>(
    () => (facilityId ? apiRequest(locale, `/warehouse/layout/areas?facilityId=${facilityId}`) : Promise.resolve([])),
    [locale, facilityId],
  );
  const [areaId, setAreaId] = useState('');
  useEffect(() => {
    const list = areas.data;
    if (list && !list.some((a) => a.id === areaId)) setAreaId(list[0]?.id ?? '');
  }, [areas.data, areaId]);

  const [layout, setLayout] = useState<WarehouseLayout | null>(null);
  const [doc, setDoc] = useState<LayoutDoc | null>(null);
  const [past, setPast] = useState<LayoutDoc[]>([]);
  const [future, setFuture] = useState<LayoutDoc[]>([]);
  const committed = useRef<LayoutDoc | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [mode, setMode] = useState<Mode>('build');
  const [focusId, setFocusId] = useState<string | null>(null);
  const [colorMode, setColorMode] = useState<ColorMode>('real');
  const [showFlows, setShowFlows] = useState(true);
  const [topView, setTopView] = useState(0);
  const [occupancy, setOccupancy] = useState<LayoutOccupancy | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ code: string; message: string } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!areaId) return;
    setLoadError(null);
    try {
      const [l, o] = await Promise.all([
        apiRequest<WarehouseLayout>(locale, `/warehouse/layout?areaId=${areaId}`),
        apiRequest<LayoutOccupancy>(locale, `/warehouse/layout/occupancy?areaId=${areaId}`),
      ]);
      setLayout(l);
      const d = toDoc(l);
      setDoc(d);
      committed.current = d;
      setPast([]);
      setFuture([]);
      setSelected([]);
      setOccupancy(o);
      // sem desenho: começa montando; com desenho: começa vendo em 3D
      setMode(l.id ? 'view' : 'build');
    } catch (e) {
      setLoadError(errorCode(e));
    }
  }, [areaId, locale]);
  useEffect(() => {
    void load();
  }, [load]);

  const dirty = useMemo(() => !!layout && !!doc && JSON.stringify(toDoc(layout)) !== JSON.stringify(doc), [layout, doc]);
  const changes = past.length;

  // sair com alterações não salvas: o navegador pergunta
  useEffect(() => {
    if (!dirty) return;
    const h = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', h);
    return () => window.removeEventListener('beforeunload', h);
  }, [dirty]);

  const onChange = useCallback((next: LayoutDoc, commit: boolean) => {
    setDoc(next);
    if (commit) {
      const prev = committed.current;
      if (prev && JSON.stringify(prev) !== JSON.stringify(next)) {
        setPast((p) => [...p.slice(-79), prev]);
        setFuture([]);
      }
      committed.current = next;
    }
  }, []);
  const undo = useCallback(() => {
    setPast((p) => {
      if (!p.length || !committed.current) return p;
      const prev = p[p.length - 1];
      setFuture((f) => [committed.current!, ...f]);
      committed.current = prev;
      setDoc(prev);
      return p.slice(0, -1);
    });
  }, []);
  const redo = useCallback(() => {
    setFuture((f) => {
      if (!f.length || !committed.current) return f;
      const next = f[0];
      setPast((p) => [...p, committed.current!]);
      committed.current = next;
      setDoc(next);
      return f.slice(1);
    });
  }, []);
  useEffect(() => {
    if (mode !== 'build') return;
    const h = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        redo();
      }
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [mode, undo, redo]);

  const save = async () => {
    if (!doc || !layout) return;
    setBusy(true);
    setError(null);
    try {
      const r = await apiRequest<LayoutSaved>(locale, `/warehouse/layout?areaId=${areaId}`, {
        method: 'PUT',
        body: { version: layout.version, ...doc },
      });
      setLayout(r.layout);
      const d = toDoc(r.layout);
      setDoc(d);
      committed.current = d;
      setPast([]);
      setFuture([]);
      showToast(t('saved', { created: r.created, removed: r.removed, docks: r.docks }));
      setOccupancy(await apiRequest<LayoutOccupancy>(locale, `/warehouse/layout/occupancy?areaId=${areaId}`));
      void areas.reload();
    } catch (e) {
      if (e instanceof ApiFailure) {
        const f = e.error.fields ? Object.entries(e.error.fields)[0] : null;
        // o campo vem como "elements.3.street": aponta o item na planta e seleciona
        const idx = f ? /^elements\.(\d+)\./.exec(f[0]) : null;
        const el = idx ? doc.elements[Number(idx[1])] : undefined;
        if (el) {
          setSelected([el.id]);
          setMode('build');
        }
        const who = el ? (el.type === 'rack' ? t('rack.title', { n: String(el.street).padStart(2, '0') }) : el.type === 'dock' ? el.code : el.label || t(`types.${el.type}`)) : '';
        setError({ code: e.error.code, message: f ? `${who ? `${who}: ` : ''}${tr(f[1])}` : e.error.message });
      } else setError({ code: 'errors.generic', message: tAll('errors.generic') });
    } finally {
      setBusy(false);
    }
  };

  const view3D = (id: string | null) => {
    setFocusId(id);
    setMode('view');
  };

  const occ = occupancy?.totals;
  const racks = doc?.elements.filter((e) => e.type === 'rack').length ?? 0;
  const docksN = doc?.elements.filter((e) => e.type === 'dock').length ?? 0;
  const area = layout?.area;

  return (
    <section className="content content--wide ly-page">
      <div className="ly-top">
        <div className="ly-top__title">
          <div className="breadcrumb">
            <a href={`/${locale}/armazem`}>{tAll('nav.warehouse')}</a> › {t('title')}
          </div>
          <h1>{area ? area.name : t('title')}</h1>
        </div>
        <div className="ly-modes" role="tablist">
          <button type="button" role="tab" aria-selected={mode === 'build'} className={mode === 'build' ? 'ly-mode ly-mode--on' : 'ly-mode'} onClick={() => setMode('build')}>
            ✎ {t('modes.build')}
          </button>
          <button type="button" role="tab" aria-selected={mode === 'view'} className={mode === 'view' ? 'ly-mode ly-mode--on' : 'ly-mode'} onClick={() => view3D(null)}>
            ◆ {t('modes.view')}
          </button>
        </div>
        <label className="inline-field">
          <span>{tAll('catalog.common.facility')}</span>
          <select className="input" value={facilityId} onChange={(e) => setFacilityId(e.target.value)} disabled={dirty}>
            {facilities.data?.map((f) => (
              <option key={f.id} value={f.id}>
                {f.label}
              </option>
            ))}
          </select>
        </label>
        <label className="inline-field">
          <span>{t('area')}</span>
          <select className="input" value={areaId} onChange={(e) => setAreaId(e.target.value)} disabled={dirty}>
            {areas.data?.map((a) => (
              <option key={a.id} value={a.id}>
                {a.code} · {a.name}
                {a.hasLayout ? '' : ` (${t('noLayoutYet')})`}
              </option>
            ))}
          </select>
        </label>
        <div className="ly-top__save">
          {mode === 'build' && layout?.canEdit && (
            <>
              <button type="button" className="btn btn-small" disabled={!past.length} onClick={undo} title="Ctrl+Z">
                ↶
              </button>
              <button type="button" className="btn btn-small" disabled={!future.length} onClick={redo} title="Ctrl+Y">
                ↷
              </button>
            </>
          )}
          {dirty ? (
            <span className="ly-dirty">{t('dirty', { n: changes })}</span>
          ) : layout?.updatedAt ? (
            <span className="muted small">{t('savedBy', { name: layout.updatedBy ?? '—', date: fmt.dateTime(new Date(layout.updatedAt), { dateStyle: 'short', timeStyle: 'short' }) })}</span>
          ) : null}
          {layout?.canEdit && (
            <>
              <button type="button" className="btn btn-small" disabled={!dirty || busy} onClick={() => layout && (setDoc(toDoc(layout)), (committed.current = toDoc(layout)), setPast([]), setFuture([]))}>
                {tAll('common.discard')}
              </button>
              <button type="button" className="btn btn-primary btn-small" disabled={!dirty || busy} onClick={() => void save()}>
                {busy ? tAll('common.loading') : t('save')}
              </button>
            </>
          )}
        </div>
      </div>

      {(loadError || facilities.error || areas.error) && <div className="alert alert-error">{tr((loadError ?? facilities.error ?? areas.error)!)}</div>}
      {error && (
        <div className="alert alert-error" role="alert">
          {error.message}
          {error.code === 'layout.errors.stale' && (
            <button type="button" className="btn btn-small" onClick={() => void load()}>
              {t('reload')}
            </button>
          )}
        </div>
      )}
      {areas.data && areas.data.length === 0 && <div className="card pad muted">{t('noAreas')}</div>}

      {doc && layout && mode === 'build' && (
        <Editor2D
          doc={doc}
          readOnly={!layout.canEdit}
          selected={selected}
          onSelect={setSelected}
          onChange={onChange}
          onView3D={(id) => view3D(id)}
          docks={layout.docks}
        />
      )}

      {doc && layout && mode === 'view' && (
        <div className="ly-viewer">
          <aside className="ly-side ly-side--3d">
            <div className="ly-kpis">
              <div>
                <b>{racks}</b>
                <span>{t('kpi.racks')}</span>
              </div>
              <div>
                <b>{(occ?.capacity ?? 0).toLocaleString(locale)}</b>
                <span>{t('kpi.pallets')}</span>
              </div>
              <div>
                <b>{occ && occ.capacity ? fmt.number(occ.pallets / occ.capacity, { style: 'percent', maximumFractionDigits: 1 }) : '—'}</b>
                <span>{t('kpi.occupancy')}</span>
              </div>
              <div>
                <b>{(occ?.pallets ?? 0).toLocaleString(locale)}</b>
                <span>{t('kpi.occupied')}</span>
              </div>
              <div>
                <b>{docksN}</b>
                <span>{t('kpi.docks')}</span>
              </div>
              <div>
                <b>{Math.round(doc.width * doc.depth).toLocaleString(locale)} m²</b>
                <span>{t('kpi.area')}</span>
              </div>
            </div>
            {dirty && <div className="note">{t('unsaved3d')}</div>}
            {!!occ?.lotsOutside && <div className="note">{t('lotsOutside', { n: occ.lotsOutside })}</div>}
            <section>
              <h3>{t('3d.colors')}</h3>
              <div className="ly-seg">
                {(['real', 'client', 'status'] as const).map((m) => (
                  <button key={m} type="button" className={colorMode === m ? 'ly-seg__on' : ''} aria-pressed={colorMode === m} onClick={() => setColorMode(m)}>
                    {t(`3d.color.${m}`)}
                  </button>
                ))}
              </div>
              <p className="muted small">{t('3d.realHint')}</p>
            </section>
            <section>
              <h3>{t('3d.camera')}</h3>
              <div className="ly-actions">
                <button type="button" className="btn btn-small" onClick={() => (setFocusId(null), setTopView((v) => (v % 2 === 0 ? v + 2 : v + 1)))}>
                  {t('3d.overview')}
                </button>
                <button type="button" className="btn btn-small" onClick={() => (setFocusId(null), setTopView((v) => (v % 2 === 1 ? v + 2 : v + 1)))}>
                  {t('3d.top')}
                </button>
                <label className="check small">
                  <input type="checkbox" checked={showFlows} onChange={(e) => setShowFlows(e.target.checked)} />
                  {t('flows.title')}
                </label>
              </div>
              <p className="muted small">{t('3d.mouse')}</p>
            </section>
            <section>
              <h3>{t('3d.byStreet')}</h3>
              <ul className="ly-bars">
                {(occupancy?.byElement ?? [])
                  .map((b) => ({ ...b, el: doc.elements.find((e) => e.id === b.element) }))
                  .filter((b) => b.el)
                  .sort((a, b) => {
                    const ka = a.el!.type === 'rack' ? `0${String((a.el as { street: number }).street).padStart(3, '0')}` : `1${a.el!.label ?? ''}`;
                    const kb = b.el!.type === 'rack' ? `0${String((b.el as { street: number }).street).padStart(3, '0')}` : `1${b.el!.label ?? ''}`;
                    return ka.localeCompare(kb);
                  })
                  .map((b) => {
                    const pct = b.total ? Math.round((b.used / b.total) * 100) : 0;
                    const name = b.el!.type === 'rack' ? `R${String((b.el as { street: number }).street).padStart(2, '0')}` : b.el!.label || (b.el as { prefix: string }).prefix;
                    return (
                      <li key={b.element}>
                        <button type="button" onClick={() => setFocusId(b.element)} title={t('3d.focus')}>
                          <span className="ly-bars__name">{name}</span>
                          <span className="ly-bars__track" aria-hidden>
                            <span style={{ width: `${pct}%` }} className={pct >= 90 ? 'ly-bars__fill ly-bars__fill--hi' : 'ly-bars__fill'} />
                          </span>
                          <span className="ly-bars__val">{pct}%</span>
                        </button>
                      </li>
                    );
                  })}
              </ul>
            </section>
          </aside>
          <View3D doc={doc} occupancy={occupancy} focusId={focusId} colorMode={colorMode} showFlows={showFlows} topView={topView} />
        </div>
      )}
      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </section>
  );
}
