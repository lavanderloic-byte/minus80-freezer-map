'use client';

import { CSSProperties, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { supabase, supabaseConfigured } from '@/lib/supabase';

const levels = ['L1', 'L2', 'L3', 'L4'] as const;
const columns = ['C1', 'C2', 'C3', 'C4', 'C5'] as const;

type Level = (typeof levels)[number];
type Column = (typeof columns)[number];
type Slot = { id: string; level: Level; column: Column; height: string; depth: string; occupant: string };
type StoredSlot = { id: string; occupant: string };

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
  const refreshRequest = useRef(0);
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
    const request = ++refreshRequest.current;
    const controller = new AbortController();
    const deadline = window.setTimeout(() => controller.abort(), 10_000);
    setStatus((current) => current === 'error' ? 'loading' : current);
    try {
      if (!supabaseConfigured) throw new Error('数据库尚未配置');
      const { data, error } = await supabase
        .from('freezer_slots')
        .select('id, occupant')
        .neq('occupant', '')
        .order('id')
        .abortSignal(controller.signal);
      if (request !== refreshRequest.current) return;
      if (error) throw error;
      const owners = new Map((data as StoredSlot[]).map((slot) => [slot.id, slot.occupant]));
      setSlots(emptySlots().map((slot) => ({ ...slot, occupant: owners.get(slot.id) ?? '' })));
      setHasSnapshot(true);
      setStatus('ready');
    } catch {
      if (request === refreshRequest.current) setStatus('error');
    } finally {
      window.clearTimeout(deadline);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(), 30_000);
    return () => {
      refreshRequest.current += 1;
      window.clearInterval(timer);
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
          {status === 'ready' && <p className="subtitle">{occupied} / 400 个格位已占用</p>}
        </div>
        <button className={`live-pill ${status}`} onClick={() => void refresh()} aria-label="刷新冰箱地图">
          <span /> {status === 'ready' ? '地图已同步' : status === 'loading' ? '正在同步' : '点击重试'}
        </button>
      </header>

      {status !== 'ready' && <section className="search-panel sync-notice" role="status">
        {status === 'loading'
          ? <p>{hasSnapshot ? '正在重新连接，暂时显示上次同步的数据。' : '正在读取冰箱记录，请稍候。'}</p>
          : <><p>{hasSnapshot ? '同步失败，当前显示上次同步的数据，暂不能登记。' : '暂时无法读取冰箱记录，无法判断哪些位置为空。'}</p><button type="button" className="secondary" onClick={() => void refresh()}>重新连接</button></>}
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
        <div className="guide-heading"><div><p className="eyebrow">位置编号说明</p><h2>先看懂 L · C · H · D</h2></div><code>L2-C3-H4-D1</code></div>
        <div className="guide-grid">
          <div className="code-guide"><strong>L</strong><span>Level · 冰箱大层</span><small>L1 顶部 → L4 底部</small></div>
          <div className="code-guide"><strong>C</strong><span>Column · 架子列</span><small>C1 左侧 → C5 右侧</small></div>
          <div className="code-guide"><strong>H</strong><span>Height · 架子高度</span><small>H1 上层 → H5 下层</small></div>
          <div className="code-guide"><strong>D</strong><span>Depth · 前后深度</span><small>D1 靠门 → D4 靠冰箱内部</small></div>
        </div>
        <div className="freezer-25d" aria-label="Freezer position diagram">
          <div className="freezer-front">
            <div className="axis-c">C1　 C2　 C3　 C4　 C5</div>
            {levels.map((level) => <div className="freezer-level" key={level}><b>{level}</b><div className="mini-rack">{Array.from({ length: 5 }, (_, i) => <span key={i}>H{i + 1}</span>)}</div></div>)}
          </div>
          <div className="depth-cube"><span>D4</span><span>D3</span><span>D2</span><span>D1</span></div>
          <div className="door-label">门口</div><div className="inside-label">冰箱内部</div>
        </div>
        <p className="diagram-note">先选 <b>L</b> 大层；正面从左到右是 <b>C1–C5</b>，每个架子从上到下是 <b>H1–H5</b>；抽出对应架子后，从门口往里依次是 <b>D1–D4</b>。</p>
        <p className="example-line"><strong>例如：</strong>L2-C3-H4-D1 = 第 2 大层 → 第 3 列架子 → 第 4 层高 → 最靠门的位置。</p>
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
