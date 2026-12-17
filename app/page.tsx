'use client';

import { CSSProperties, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { supabase, supabaseConfigured } from '@/lib/supabase';

const levels = ['L1', 'L2', 'L3', 'L4'] as const;
const columns = ['C1', 'C2', 'C3', 'C4', 'C5'] as const;

type Level = (typeof levels)[number];
type Column = (typeof columns)[number];
type Slot = { id: string; level: Level; column: Column; height: string; depth: string; occupant: string };
type StoredSlot = { id: string; occupant: string };
type Snapshot = { time: number; rows: StoredSlot[] };
const snapshotKey = 'minus80:public-inventory:v1';
const maxSnapshotAge = 24 * 60 * 60_000;

function isInventory(rows: unknown): rows is StoredSlot[] {
  return Array.isArray(rows) && rows.length <= 400 && rows.every((row) =>
    row && typeof row.id === 'string' && /^L[1-4]-C[1-5]-H[1-5]-D[1-4]$/.test(row.id)
      && typeof row.occupant === 'string') && new Set(rows.map((row) => row.id)).size === rows.length;
}

function applyInventory(rows: StoredSlot[]) {
  const owners = new Map(rows.map((slot) => [slot.id, slot.occupant]));
  return emptySlots().map((slot) => ({ ...slot, occupant: owners.get(slot.id) ?? '' }));
}


function emptySlots(): Slot[] {
  return levels.flatMap((level) => Array.from({ length: 5 }, (_, h) =>
    Array.from({ length: 4 }, (_, d) => columns.map((column) => ({
      id: `${level}-${column}-H${h + 1}-D${d + 1}`,
      level, column, height: `H${h + 1}`, depth: `D${d + 1}`, occupant: '',
    }))).flat(),
  ).flat());
}

function ownerKey(occupant: string) {
  return occupant.trim().toLocaleLowerCase().split(/[-\/_.,，]/, 1)[0].trim();
}

function occupantStyle(occupant: string): CSSProperties {
  const key = ownerKey(occupant);
  let hash = 0;
  for (let i = 0; i < key.length; i += 1) hash = ((hash << 5) - hash + key.charCodeAt(i)) | 0;
  const hue = Math.abs(hash) % 360;
  return {
    '--occupant-bg': `hsl(${hue} 68% 91%)`,
    '--occupant-border': `hsl(${hue} 48% 64%)`,
    '--occupant-text': `hsl(${hue} 48% 28%)`,
  } as CSSProperties;
}

export default function Home() {
  const [activeLevel, setActiveLevel] = useState<Level>('L1');
  const [activeColumn, setActiveColumn] = useState<Column>('C1');
  const [query, setQuery] = useState('');
  const [slots, setSlots] = useState<Slot[]>(emptySlots);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [hasSnapshot, setHasSnapshot] = useState(false);
  const [lastSync, setLastSync] = useState<number | null>(null);
  const [failure, setFailure] = useState('');
  const inFlight = useRef<AbortController | null>(null);
  const [selected, setSelected] = useState<Slot | null>(null);
  const [occupantDraft, setOccupantDraft] = useState('');
  const [editCode, setEditCode] = useState('');
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const [batchMode, setBatchMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [batchOpen, setBatchOpen] = useState(false);
  const [batchOccupant, setBatchOccupant] = useState('');
  const [batchCode, setBatchCode] = useState('');

  const refresh = useCallback(async () => {
    if (inFlight.current) return;
    if (!supabaseConfigured || !navigator.onLine) {
      setFailure(!supabaseConfigured ? '库存服务未配置。' : '设备当前离线。');
      setStatus('error');
      return;
    }
    const operation = new AbortController();
    inFlight.current = operation;
    setStatus((current) => current === 'error' ? 'loading' : current);
    let reason = '暂时连接不上库存服务。';

    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        if (operation.signal.aborted) return;
        let retryable = true;
        const request = new AbortController();
        const cancel = () => request.abort();
        operation.signal.addEventListener('abort', cancel, { once: true });
        const timeout = window.setTimeout(cancel, attempt === 0 ? 7_000 : 10_000);

        try {
          const { data, error, status: httpStatus, count } = await supabase
            .from('freezer_slots')
            .select('id, occupant', { count: 'exact' })
            .neq('occupant', '')
            .order('id')
            .abortSignal(request.signal)
            .retry(false);
          if (operation.signal.aborted) return;
          if (!error && !request.signal.aborted && isInventory(data) && count === data.length) {
            const time = Date.now();
            setSlots(applyInventory(data));
            setHasSnapshot(true);
            setLastSync(time);
            setStatus('ready');
            try {
              window.sessionStorage.setItem(snapshotKey, JSON.stringify({ time, rows: data }));
            } catch { /* Storage can be unavailable in an embedded browser. */ }
            return;
          }
          retryable = request.signal.aborted || httpStatus === 0 || httpStatus === 408 || httpStatus >= 500;
          reason = request.signal.aborted ? '库存服务响应超时。'
            : httpStatus === 429 ? '库存服务请求过多，请稍后再试。'
            : httpStatus === 0 ? '暂时连接不上库存服务。'
            : error ? `库存服务返回错误（${httpStatus}）。` : '库存记录返回不完整。';
        } catch {
          reason = request.signal.aborted ? '库存服务响应超时。' : '暂时连接不上库存服务。';
        } finally {
          window.clearTimeout(timeout);
          operation.signal.removeEventListener('abort', cancel);
        }
        if (!retryable || attempt === 1) break;
        await new Promise((resolve) => window.setTimeout(resolve, 700));
      }
      if (!operation.signal.aborted) {
        setFailure(navigator.onLine ? reason : '设备当前离线。');
        setStatus('error');
      }
    } finally {
      if (inFlight.current === operation) inFlight.current = null;
    }
  }, []);

  useEffect(() => {
    try {
      const raw = window.sessionStorage.getItem(snapshotKey);
      const saved: Snapshot | null = raw ? JSON.parse(raw) : null;
      const age = saved ? Date.now() - saved.time : NaN;
      if (saved && age >= 0 && age < maxSnapshotAge && isInventory(saved.rows)) {
        setSlots(applyInventory(saved.rows));
        setHasSnapshot(true);
        setLastSync(saved.time);
      }
    } catch { /* No usable cached snapshot. */ }

    const reconnect = () => void refresh();
    const offline = () => {
      inFlight.current?.abort();
      inFlight.current = null;
      setFailure('设备当前离线。');
      setStatus('error');
    };
    const onVisible = () => { if (!document.hidden) reconnect(); };
    reconnect();
    const timer = window.setInterval(onVisible, 30_000);
    window.addEventListener('online', reconnect);
    window.addEventListener('offline', offline);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      inFlight.current?.abort();
      inFlight.current = null;
      window.clearInterval(timer);
      window.removeEventListener('online', reconnect);
      window.removeEventListener('offline', offline);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [refresh]);

  useEffect(() => {
    if (!selected && !batchOpen) return;
    const close = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setSelected(null);
        setBatchOpen(false);
      }
    };
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [selected, batchOpen]);

  const normalizedQuery = query.trim().toLocaleLowerCase();
  const matches = useMemo(() => normalizedQuery
    ? slots.filter((slot) => slot.occupant.toLocaleLowerCase().includes(normalizedQuery) || slot.id.toLowerCase().includes(normalizedQuery))
    : [], [normalizedQuery, slots]);
  const matchedIds = useMemo(() => new Set(matches.map((slot) => slot.id)), [matches]);
  const levelSlots = useMemo(() => slots.filter((slot) => slot.level === activeLevel), [activeLevel, slots]);
  const occupied = slots.filter((slot) => slot.occupant).length;

  const openSlot = (slot: Slot) => {
    setSelected(slot);
    setOccupantDraft(slot.occupant);
    setEditCode('');
    setMessage('');
  };

  const toggleBatchMode = () => {
    setBatchMode((current) => !current);
    setSelectedIds(new Set());
    setMessage('');
  };

  const toggleSlot = (slot: Slot) => {
    if (!batchMode) {
      openSlot(slot);
      return;
    }
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(slot.id)) next.delete(slot.id);
      else next.add(slot.id);
      return next;
    });
  };

  const toggleDepthGroup = (height: string, column: string) => {
    const ids = levelSlots.filter((slot) => slot.height === height && slot.column === column).map((slot) => slot.id);
    setSelectedIds((current) => {
      const next = new Set(current);
      const allSelected = ids.every((id) => next.has(id));
      ids.forEach((id) => allSelected ? next.delete(id) : next.add(id));
      return next;
    });
  };

  const toggleColumn = (column: string) => {
    if (!batchMode) return;
    const ids = levelSlots.filter((slot) => slot.column === column).map((slot) => slot.id);
    setSelectedIds((current) => {
      const next = new Set(current);
      const allSelected = ids.every((id) => next.has(id));
      ids.forEach((id) => allSelected ? next.delete(id) : next.add(id));
      return next;
    });
  };

  const saveSlot = async () => {
    if (!selected || status !== 'ready' || saving) return;
    setSaving(true);
    setMessage('');
    try {
      if (!supabaseConfigured) throw new Error('数据库尚未配置');
      const { error } = await supabase.rpc('update_freezer_slot', {
        p_id: selected.id,
        p_occupant: occupantDraft,
        p_code: editCode,
      });
      if (error) {
        if (error.message.includes('invalid_edit_code')) throw new Error('编辑码不正确');
        throw error;
      }
      setSlots((current) => current.map((slot) => slot.id === selected.id ? { ...slot, occupant: occupantDraft.trim() } : slot));
      setSelected(null);
      setEditCode('');
      setMessage('已保存');
      window.setTimeout(() => setMessage(''), 2200);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '保存失败，请重试');
    } finally { setSaving(false); }
  };

  const saveBatch = async () => {
    const ids = Array.from(selectedIds);
    if (!ids.length || status !== 'ready' || saving) return;
    setSaving(true);
    setMessage('');
    try {
      if (!supabaseConfigured) throw new Error('数据库尚未配置');
      const results = await Promise.all(ids.map((id) => supabase.rpc('update_freezer_slot', {
        p_id: id,
        p_occupant: batchOccupant,
        p_code: batchCode,
      })));
      const firstError = results.find((result) => result.error)?.error;
      if (firstError) {
        if (firstError.message.includes('invalid_edit_code')) throw new Error('编辑码不正确');
        throw firstError;
      }
      const cleaned = batchOccupant.trim();
      setSlots((current) => current.map((slot) => selectedIds.has(slot.id) ? { ...slot, occupant: cleaned } : slot));
      setBatchOpen(false);
      setBatchMode(false);
      setSelectedIds(new Set());
      setBatchOccupant('');
      setBatchCode('');
      setMessage(`已批量保存 ${ids.length} 个位置`);
      window.setTimeout(() => setMessage(''), 2400);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '批量保存失败，请重试');
    } finally { setSaving(false); }
  };

  return (
    <main className="app-shell">
      <header className="hero">
        <div>
          <p className="eyebrow">HKUST(GZ) · 共用样品存储</p>
          <h1>−80°C 冰箱地图</h1>
          {hasSnapshot && <p className="subtitle">{status !== 'ready' && '上次同步：'}{occupied} / 400 个格位已登记</p>}
        </div>
        <button className={`live-pill ${status}`} onClick={() => void refresh()} aria-label="刷新冰箱地图">
          <span /> {status === 'ready' ? '地图已同步' : status === 'loading' ? '正在同步' : '点击重试'}
        </button>
      </header>

      {status !== 'ready' && <section className="search-panel sync-notice" role="status">
        {status === 'loading'
          ? <p>{hasSnapshot ? '正在重新连接，暂时显示上次同步的数据。' : '正在读取冰箱记录，请稍候。'}</p>
          : <><p>{failure}{hasSnapshot ? '当前显示上次的地图，暂不能登记。' : '无法确认哪些位置为空。'}</p><button type="button" className="secondary" onClick={() => void refresh()}>重新连接</button></>}
        {lastSync !== null && <p className="sync-time">记录时间：{new Date(lastSync).toLocaleString('zh-CN', { timeZone: 'Asia/Hong_Kong', hour12: false })}</p>}
      </section>}
      {hasSnapshot && <section className="search-panel" aria-label="查找冰箱格位">
        <label htmlFor="search">搜索姓名、类别或格位</label>
        <div className="search-box">
          <span aria-hidden="true">⌕</span>
          <input id="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="例如：Virus 或 L2-C3-H4-D1" autoComplete="off" />
          {query && <button onClick={() => setQuery('')} aria-label="Clear search">×</button>}
        </div>
        {normalizedQuery && matches.length === 0 && <p className="search-hint no-match">未找到“{query.trim()}”对应的格位</p>}
        {matches.length > 0 && <div className="results" aria-live="polite"><p>找到 <strong>{matches.length}</strong> 个位置</p><div>{matches.map((slot) => <button key={slot.id} onClick={() => { setActiveLevel(slot.level); setActiveColumn(slot.column); if (batchMode) toggleSlot(slot); else openSlot(slot); }}><strong>{slot.id}</strong><span>{slot.occupant || '空位'}</span></button>)}</div></div>}
      </section>}

      {hasSnapshot && <section className="map-card">
        <div className="map-heading"><h2>选格位</h2><button className={`batch-toggle ${batchMode ? 'active' : ''}`} onClick={toggleBatchMode}>{batchMode ? '退出批量选择' : '＋ 批量占用'}</button></div>

        <nav className="level-tabs" aria-label="Freezer levels">
          {levels.map((level, index) => <button key={level} className={activeLevel === level ? 'active' : ''} aria-pressed={activeLevel === level} onClick={() => setActiveLevel(level)}><strong>{level}</strong><small>{index === 0 ? '顶部' : index === 3 ? '底部' : `第 ${index + 1} 层`}</small>{normalizedQuery && matches.some((slot) => slot.level === level) && <em>{matches.filter((slot) => slot.level === level).length}</em>}</button>)}
        </nav>

        {batchMode && <div className="batch-banner"><div><strong>批量选择模式</strong><span>可逐格选择、全选 D1–D4，或直接点 C1–C5 全选整列</span></div><b>{selectedIds.size} 个已选</b></div>}

        <div className="mobile-columns">
          <p>架子列 <span>从左到右</span></p>
          <div role="group" aria-label="选择架子列">
            {columns.map((column) => {
              const count = matches.filter((slot) => slot.level === activeLevel && slot.column === column).length;
              return <button type="button" key={column} aria-pressed={activeColumn === column} onClick={() => setActiveColumn(column)}>{column}{count > 0 && <small aria-label={`${count} 个匹配`}>{count}</small>}</button>;
            })}
          </div>
          {batchMode && <button type="button" className="mobile-select-column" onClick={() => toggleColumn(activeColumn)}>
            {levelSlots.filter((slot) => slot.column === activeColumn).every((slot) => selectedIds.has(slot.id)) ? '取消整列选择' : `全选 ${activeLevel} · ${activeColumn} 的 20 格`}
          </button>}
        </div>

        <div className="map-subheading"><div><strong>{activeLevel}<b className="mobile-column-label"> · {activeColumn}</b></strong><span>{activeLevel === 'L1' ? '顶部大层' : activeLevel === 'L4' ? '底部大层' : `第 ${Number(activeLevel.slice(1))} 大层`}</span></div><div className="legend"><span className="available" /> 空位 <span className="occupied" /> 已占用 <span className="highlighted" /> 匹配 {batchMode && <><span className="selected-key" /> 已选择</>}</div></div>

        <div className={`column-labels ${batchMode ? 'batch-columns' : ''}`}><span />{columns.map((column) => {
          const columnSlots = levelSlots.filter((slot) => slot.column === column);
          const allSelected = columnSlots.length > 0 && columnSlots.every((slot) => selectedIds.has(slot.id));
          return batchMode
            ? <button key={column} className={allSelected ? 'active' : ''} onClick={() => toggleColumn(column)}><strong>{column}</strong><small>{allSelected ? '✓ 已全选' : '全选整列'}</small></button>
            : <strong key={column}>{column}</strong>;
        })}</div>

        <div className="shelf-list">
          {Array.from({ length: 5 }, (_, h) => `H${h + 1}`).map((height) => <section className="shelf-row" key={height}>
            <div className="shelf-label"><strong>{height}</strong><small>上 → 下</small></div>
            {columns.map((column) => {
              const groupSlots = levelSlots.filter((slot) => slot.height === height && slot.column === column);
              const groupSelected = groupSlots.every((slot) => selectedIds.has(slot.id));
              return <div className={`depth-group ${activeColumn === column ? 'mobile-current' : ''}`} key={column}>
                {batchMode && <button className={`select-depths ${groupSelected ? 'active' : ''}`} onClick={() => toggleDepthGroup(height, column)}>{groupSelected ? '✓ D1–D4' : 'D1–D4 全选'}</button>}
                <div className="depth-stack">{groupSlots.map((slot) => <button
                  key={slot.id}
                  style={slot.occupant ? occupantStyle(slot.occupant) : undefined}
                  className={`${slot.occupant ? 'occupied occupant-colored' : ''} ${matchedIds.has(slot.id) ? 'matched' : ''} ${normalizedQuery && !matchedIds.has(slot.id) ? 'dimmed' : ''} ${selectedIds.has(slot.id) ? 'batch-selected' : ''}`}
                  aria-label={`${slot.id}, ${slot.occupant || 'available'}`}
                  title={`${slot.id}${slot.occupant ? ` · ${slot.occupant}` : ''}`}
                  onClick={() => toggleSlot(slot)}
                >{selectedIds.has(slot.id) && <i>✓</i>}<span>{slot.depth}</span><small>{slot.occupant || <span className="mobile-empty">空位</span>}</small></button>)}</div>
              </div>;
            })}
          </section>)}
        </div>
      </section>}

      {batchMode && <div className="batch-action-bar"><div><strong>{selectedIds.size}</strong><span>个位置已选择</span></div><button onClick={() => setBatchOpen(true)} disabled={!selectedIds.size}>批量登记</button></div>}

      <details className="position-guide position-help">
        <summary>格位编号怎么看？</summary>
        <div className="locator-example"><span>跟着绿格找这个位置</span><code>L2-C3-H4-D1</code></div>
        <div className="locator-steps">
          <figure className="locator-card">
            <figcaption><span>01</span><div><strong>打开门：第 2 层、第 3 列</strong><small>面对冰箱，C1 在左，L1 在上。</small></div></figcaption>
            <div className="locator-front" aria-label="冰箱正视图，标出 L2 层 C3 列" role="img">
              <span />{columns.map((column) => <b key={column}>{column}</b>)}
              {levels.map((level) => <div className="locator-row" key={level}><b>{level}</b>{columns.map((column) =>
                <span key={column} className={level === 'L2' && column === 'C3' ? 'locator-hit' : ''}>{level === 'L2' && column === 'C3' ? '✓' : ''}</span>)}</div>)}
            </div>
          </figure>
          <figure className="locator-card">
            <figcaption><span>02</span><div><strong>看架子：从上数第 4 格</strong><small>这是 L2 · C3 的单个架子。</small></div></figcaption>
            <div className="locator-rack" role="img" aria-label="架子正视图，H1 到 H5 从上往下，标出 H4">
              {Array.from({ length: 5 }, (_, i) => <span key={i} className={i === 3 ? 'locator-hit' : ''}>H{i + 1}{i === 3 ? ' ✓' : ''}</span>)}
            </div>
          </figure>
          <figure className="locator-card">
            <figcaption><span>03</span><div><strong>看深度：拿最靠门的盒子</strong><small>同一高度，从打开的门往里数。</small></div></figcaption>
            <div className="locator-depth" role="img" aria-label="俯视图，从门口到冰箱内部依次是 D1 到 D4">
              <div><span>门口</span><i aria-hidden="true">→</i><span>冰箱内部</span></div>
              <ol>{['D1', 'D2', 'D3', 'D4'].map((depth, i) => <li key={depth} className={i === 0 ? 'locator-hit' : ''}>{depth}{i === 0 ? ' ✓' : ''}</li>)}</ol>
            </div>
          </figure>
        </div>
        <button type="button" className="locator-jump" disabled={!hasSnapshot || batchMode} onClick={() => {
          const slot = slots.find((item) => item.id === 'L2-C3-H4-D1');
          if (!slot) return;
          setActiveLevel(slot.level);
          setActiveColumn(slot.column);
          openSlot(slot);
        }}>查看示例格位 ↗</button>
      </details>

      {selected && <div className="modal-backdrop" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && setSelected(null)}>
        <section className="slot-modal" role="dialog" aria-modal="true" aria-labelledby="slot-title">
          <button className="modal-close" onClick={() => setSelected(null)} aria-label="Close">×</button>
          <p className="eyebrow">位置代码</p><h2 id="slot-title">{selected.id}</h2>
          <dl><div><dt>大层 L</dt><dd>{selected.level}</dd></div><div><dt>列 C</dt><dd>{selected.column}</dd></div><div><dt>高度 H</dt><dd>{selected.height}</dd></div><div><dt>深度 D</dt><dd>{selected.depth}</dd></div></dl>
          <label htmlFor="occupant">占用者 / 类别</label><input id="occupant" value={occupantDraft} onChange={(event) => setOccupantDraft(event.target.value)} maxLength={80} placeholder="姓名 或 姓名 - Category" autoFocus />
          <p className="form-help">留空并保存，即可释放该位置。</p>
          <label className="code-label" htmlFor="edit-code">实验室编辑码</label><input className="code-input" id="edit-code" name="freezer-code" value={editCode} onChange={(event) => setEditCode(event.target.value)} type="text" inputMode="numeric" autoComplete="off" spellCheck={false} placeholder="输入编辑码" />
          {message && <p className="form-message" role="alert">{message}</p>}
          <div className="modal-actions"><button className="secondary" onClick={() => setSelected(null)}>取消</button><button className="primary" onClick={() => void saveSlot()} disabled={saving || !editCode || status !== 'ready'}>{saving ? '正在保存…' : '保存'}</button></div>
        </section>
      </div>}

      {batchOpen && <div className="modal-backdrop" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && setBatchOpen(false)}>
        <section className="slot-modal batch-modal" role="dialog" aria-modal="true" aria-labelledby="batch-title">
          <button className="modal-close" onClick={() => setBatchOpen(false)} aria-label="Close">×</button>
          <p className="eyebrow">批量占用</p><h2 id="batch-title">登记 {selectedIds.size} 个位置</h2>
          <p className="batch-summary">这些位置会统一写入同一个占用者 / 类别。若其中已有占用信息，将被新的内容覆盖。</p>
          <label htmlFor="batch-occupant">占用者 / 类别</label><input id="batch-occupant" value={batchOccupant} onChange={(event) => setBatchOccupant(event.target.value)} maxLength={80} placeholder="例如：Wen - Virus" autoFocus />
          <p className="form-help">留空并保存，可以一次释放所有已选位置。</p>
          <label className="code-label" htmlFor="batch-code">实验室编辑码</label><input className="code-input" id="batch-code" name="freezer-batch-code" value={batchCode} onChange={(event) => setBatchCode(event.target.value)} type="text" inputMode="numeric" autoComplete="off" spellCheck={false} placeholder="输入编辑码" />
          {message && <p className="form-message" role="alert">{message}</p>}
          <div className="modal-actions"><button className="secondary" onClick={() => setBatchOpen(false)}>取消</button><button className="primary" onClick={() => void saveBatch()} disabled={saving || !batchCode || status !== 'ready'}>{saving ? '正在保存…' : `保存 ${selectedIds.size} 个位置`}</button></div>
        </section>
      </div>}

      {message.startsWith('已') && <div className="toast" role="status">✓ {message}</div>}
    </main>
  );
}
