'use client';
/**
 * Éditeur de mails à blocs (façon Mailchimp) : on ajoute des blocs, on les modifie directement dans le mail,
 * on les déplace (glisser ou flèches), et le panneau de droite règle le bloc choisi (image, lien, couleur…).
 * Le serveur nettoie tout à l'enregistrement et fait le rendu final (tableaux compatibles Outlook).
 */
import { useEffect, useRef, useState } from 'react';
import {
  Heading, Type, Image as ImageIcon, MousePointerClick, Minus, MoveVertical, Columns2, Code, ArrowUp, ArrowDown, Copy, Trash2, GripVertical,
  Bold, Italic, Underline, Link2, List, ListOrdered, AlignLeft, AlignCenter, AlignRight, Upload, X, Braces, Palette,
} from 'lucide-react';
import { useApi } from '@/lib/use-api';
import { apiUpload } from '@/lib/api';

export type Align = 'left' | 'center' | 'right';
interface Col { src: string; alt: string; href: string; html: string }
export type Block =
  | { id: string; type: 'heading'; text: string; size?: 'xl' | 'l' | 'm'; align?: Align; color?: string }
  | { id: string; type: 'text'; html: string; align?: Align }
  | { id: string; type: 'image'; src: string; alt: string; width: number; align?: Align; href?: string }
  | { id: string; type: 'button'; label: string; url: string; align?: Align; color?: string }
  | { id: string; type: 'divider' }
  | { id: string; type: 'spacer'; height: number }
  | { id: string; type: 'columns'; left: Col; right: Col }
  | { id: string; type: 'html'; html: string };
export interface Design { bg?: string; accent?: string; header?: boolean; headerImage?: string }
type Var = { key: string; label: string; fallback: string };

const DEF = { bg: '#f2f4f1', accent: '#174c39' };
let seq = 0;
const nid = () => `b${Date.now().toString(36)}${(seq++).toString(36)}`;
const emptyCol = (): Col => ({ src: '', alt: '', href: '', html: '<p>Votre texte</p>' });

const PALETTE: { type: Block['type']; label: string; ic: typeof Type; make: () => Block }[] = [
  { type: 'heading', label: 'Titre', ic: Heading, make: () => ({ id: nid(), type: 'heading', text: 'Votre titre', size: 'l' }) },
  { type: 'text', label: 'Texte', ic: Type, make: () => ({ id: nid(), type: 'text', html: '<p>Votre texte…</p>' }) },
  { type: 'image', label: 'Image', ic: ImageIcon, make: () => ({ id: nid(), type: 'image', src: '', alt: '', width: 100, align: 'center' }) },
  { type: 'button', label: 'Bouton', ic: MousePointerClick, make: () => ({ id: nid(), type: 'button', label: 'Prendre rendez-vous', url: '{{lien_rdv}}', align: 'left' }) },
  { type: 'columns', label: 'Image + texte', ic: Columns2, make: () => ({ id: nid(), type: 'columns', left: { ...emptyCol(), html: '' }, right: emptyCol() }) },
  { type: 'divider', label: 'Séparateur', ic: Minus, make: () => ({ id: nid(), type: 'divider' }) },
  { type: 'spacer', label: 'Espace', ic: MoveVertical, make: () => ({ id: nid(), type: 'spacer', height: 24 }) },
  { type: 'html', label: 'HTML libre', ic: Code, make: () => ({ id: nid(), type: 'html', html: '<p style="text-align:center">Votre HTML</p>' }) },
];
const LABEL: Record<Block['type'], string> = Object.fromEntries(PALETTE.map((p) => [p.type, p.label])) as Record<Block['type'], string>;

/* ------------------------------------------------------------ zone modifiable (texte riche ou simple) */

function Editable({ value, onChange, rich, className, style, onFocus, placeholder, ariaLabel }: {
  value: string; onChange: (v: string) => void; rich?: boolean; className?: string; style?: React.CSSProperties; onFocus?: (el: HTMLElement) => void; placeholder?: string; ariaLabel: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  // on n'écrit dans la zone que si elle n'a pas le focus (sinon le curseur saute à chaque frappe)
  useEffect(() => {
    const el = ref.current;
    if (!el || document.activeElement === el) return;
    if (rich ? el.innerHTML !== value : el.innerText !== value) { if (rich) el.innerHTML = value; else el.innerText = value; }
  }, [value, rich]);
  return (
    <div
      ref={ref} role="textbox" aria-multiline={rich} aria-label={ariaLabel} tabIndex={0}
      className={`mb-editable ${className ?? ''}`} style={style} data-placeholder={placeholder}
      contentEditable suppressContentEditableWarning
      onFocus={(e) => onFocus?.(e.currentTarget)}
      onInput={(e) => onChange(rich ? e.currentTarget.innerHTML : e.currentTarget.innerText)}
      onKeyDown={(e) => { if (!rich && e.key === 'Enter') e.preventDefault(); }}
      // collage : texte brut seulement (pas la mise en forme de Word ou d'une page web)
      onPaste={(e) => { e.preventDefault(); const t = e.clipboardData.getData('text/plain'); document.execCommand(rich ? 'insertText' : 'insertText', false, rich ? t : t.replace(/\s*\n\s*/g, ' ')); }}
    />
  );
}

/* ------------------------------------------------------------ barre de mise en forme */

function RichToolbar({ variables, accent }: { variables: Var[]; accent: string }) {
  const cmd = (c: string, v?: string) => document.execCommand(c, false, v);
  const keep = (e: React.MouseEvent) => e.preventDefault(); // garde la sélection dans le texte
  const [open, setOpen] = useState<'' | 'vars' | 'color'>('');
  return (
    <div className="mb-rich-toolbar" role="toolbar" aria-label="Mise en forme du texte" onMouseDown={keep}>
      <button type="button" title="Gras" aria-label="Gras" onClick={() => cmd('bold')}><Bold size={15} /></button>
      <button type="button" title="Italique" aria-label="Italique" onClick={() => cmd('italic')}><Italic size={15} /></button>
      <button type="button" title="Souligné" aria-label="Souligné" onClick={() => cmd('underline')}><Underline size={15} /></button>
      <span className="sep" />
      <button type="button" title="Lien" aria-label="Ajouter un lien" onClick={() => { const u = prompt('Adresse du lien (https://…, mailto:… ou {{lien_rdv}})', 'https://'); if (u) cmd('createLink', u.trim()); }}><Link2 size={15} /></button>
      <button type="button" title="Liste à puces" aria-label="Liste à puces" onClick={() => cmd('insertUnorderedList')}><List size={15} /></button>
      <button type="button" title="Liste numérotée" aria-label="Liste numérotée" onClick={() => cmd('insertOrderedList')}><ListOrdered size={15} /></button>
      <span className="sep" />
      <button type="button" title="Aligner à gauche" aria-label="Aligner à gauche" onClick={() => cmd('justifyLeft')}><AlignLeft size={15} /></button>
      <button type="button" title="Centrer" aria-label="Centrer" onClick={() => cmd('justifyCenter')}><AlignCenter size={15} /></button>
      <button type="button" title="Aligner à droite" aria-label="Aligner à droite" onClick={() => cmd('justifyRight')}><AlignRight size={15} /></button>
      <span className="sep" />
      <div className="mb-pop-wrap">
        <button type="button" title="Couleur du texte" aria-label="Couleur du texte" aria-expanded={open === 'color'} onClick={() => setOpen(open === 'color' ? '' : 'color')}><Palette size={15} /></button>
        {open === 'color' && <div className="mb-pop mb-colors">{[accent, '#1f2d27', '#6b7a72', '#b45309', '#b91c1c', '#1d4ed8'].map((c) => <button key={c} type="button" aria-label={`Couleur ${c}`} style={{ background: c }} onClick={() => { cmd('foreColor', c); setOpen(''); }} />)}</div>}
      </div>
      <div className="mb-pop-wrap">
        <button type="button" className="mb-vars-btn" aria-expanded={open === 'vars'} onClick={() => setOpen(open === 'vars' ? '' : 'vars')}><Braces size={14} /> Variable</button>
        {open === 'vars' && (
          <div className="mb-pop mb-vars" role="menu">
            {variables.map((v) => <button key={v.key} type="button" role="menuitem" onClick={() => { cmd('insertText', `{{${v.key}}}`); setOpen(''); }}><b>{v.label}</b><span>{v.fallback ? `sinon « ${v.fallback} »` : 'sinon retiré'}</span></button>)}
          </div>
        )}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------ choix d'une image */

function ImagePicker({ onPick, onClose }: { onPick: (url: string) => void; onClose: () => void }) {
  const lib = useApi<{ items: { url: string }[] }>('/api/campaigns/images');
  const [busy, setBusy] = useState(false); const [err, setErr] = useState(''); const [url, setUrl] = useState('');
  async function upload(f: File) {
    setBusy(true); setErr('');
    try { const form = new FormData(); form.append('file', f); const r = await apiUpload<{ url: string }>('/api/campaigns/images', form); onPick(r.url); }
    catch (e) { setErr(e instanceof Error ? e.message : 'Envoi impossible.'); } finally { setBusy(false); }
  }
  return (
    <div className="mb-modal" role="dialog" aria-modal="true" aria-label="Choisir une image" onClick={onClose}>
      <div className="mb-modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="mb-modal-head"><strong>Choisir une image</strong><button type="button" className="icon-btn" aria-label="Fermer" onClick={onClose}><X size={16} /></button></div>
        <label className="mb-drop">
          <Upload size={18} aria-hidden /> {busy ? 'Envoi…' : 'Envoyer une image depuis l’ordinateur (JPEG, PNG, WebP)'}
          <input type="file" accept="image/*" className="sr-only" disabled={busy} onChange={(e) => { const f = e.target.files?.[0]; if (f) upload(f); }} />
        </label>
        {err && <p className="state error" role="alert">{err}</p>}
        <p className="muted" style={{ fontSize: '0.8rem', margin: '0.2rem 0 0.4rem' }}>Elle est convertie pour les messageries (JPEG/PNG, 1200 px max) et hébergée sur le site JJD.</p>
        <div className="row" style={{ gap: '0.4rem' }}>
          <label className="sr-only" htmlFor="mb-img-url">Adresse d’une image en ligne</label>
          <input id="mb-img-url" className="input" style={{ flex: 1, minWidth: 0 }} placeholder="… ou l’adresse d’une image en ligne (https://…)" value={url} onChange={(e) => setUrl(e.target.value)} />
          <button type="button" className="btn" disabled={!/^https:\/\//.test(url.trim())} onClick={() => onPick(url.trim())}>Utiliser</button>
        </div>
        <div className="mb-lib-title">Images déjà utilisées</div>
        {lib.loading ? <p className="muted">Chargement…</p> : !lib.data?.items.length ? <p className="muted">Aucune pour l’instant.</p> : (
          <div className="mb-lib">{lib.data.items.map((i) => <button key={i.url} type="button" onClick={() => onPick(i.url)} aria-label="Utiliser cette image"><img src={i.url} alt="" loading="lazy" /></button>)}</div>
        )}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------ l'éditeur */

export default function MailBuilder({ blocks, design, variables, onChange }: {
  blocks: Block[]; design: Design | undefined; variables: Var[]; onChange: (v: { blocks: Block[]; design?: Design }) => void;
}) {
  const [sel, setSel] = useState<string | null>(null);
  const [pick, setPick] = useState<null | ((url: string) => void)>(null);
  const [drag, setDrag] = useState<{ id: string; over: number } | null>(null);
  const d = { ...DEF, header: true, ...(design ?? {}) };
  const set = (next: Block[]) => onChange({ blocks: next, design });
  const upd = (id: string, patch: Partial<Block>) => set(blocks.map((b) => (b.id === id ? ({ ...b, ...patch } as Block) : b)));
  const setDesign = (p: Partial<Design>) => onChange({ blocks, design: { ...(design ?? {}), ...p } });
  const idx = (id: string) => blocks.findIndex((b) => b.id === id);
  const move = (id: string, dir: -1 | 1) => { const i = idx(id), j = i + dir; if (j < 0 || j >= blocks.length) return; const n = [...blocks]; [n[i], n[j]] = [n[j]!, n[i]!]; set(n); };
  const add = (b: Block) => { const i = sel ? idx(sel) : -1; const n = [...blocks]; n.splice(i >= 0 ? i + 1 : n.length, 0, b); set(n); setSel(b.id); };
  const selected = blocks.find((b) => b.id === sel) ?? null;

  return (
    <div className="mb">
      <aside className="mb-palette" aria-label="Ajouter un bloc">
        <div className="mb-side-title">Ajouter</div>
        {PALETTE.map((p) => { const Ic = p.ic; return <button key={p.type} type="button" className="mb-pal-item" onClick={() => add(p.make())}><Ic size={16} aria-hidden /> {p.label}</button>; })}
        <p className="muted mb-hint">Le bloc s’ajoute sous celui qui est sélectionné.</p>
      </aside>

      <div className="mb-canvas" style={{ background: d.bg }} onClick={() => setSel(null)}>
        <div className="mb-mail" onClick={(e) => e.stopPropagation()}>
          {d.header !== false && (d.headerImage
            ? <img className="mb-header-img" src={d.headerImage} alt="En-tête" />
            : <div className="mb-header" style={{ background: d.accent }}><b>JJD CONSULT</b><span>Maintenance · Facility Management · Rénovation</span></div>)}
          <div className="mb-body">
            {!blocks.length && <p className="muted mb-empty">Mail vide : ajoutez des blocs avec la colonne de gauche.</p>}
            {blocks.map((b, i) => (
              <div
                key={b.id} className={`mb-block${sel === b.id ? ' on' : ''}${drag && drag.over === i && drag.id !== b.id ? ' drop' : ''}`}
                onClick={() => setSel(b.id)}
                onDragOver={(e) => { if (drag) { e.preventDefault(); if (drag.over !== i) setDrag({ ...drag, over: i }); } }}
                onDrop={(e) => { e.preventDefault(); if (!drag) return; const from = idx(drag.id); const n = [...blocks]; const [m] = n.splice(from, 1); n.splice(i, 0, m!); set(n); setDrag(null); }}
              >
                <div className="mb-block-bar" onClick={(e) => e.stopPropagation()}>
                  <span className="mb-grip" draggable onDragStart={(e) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', b.id); setDrag({ id: b.id, over: i }); }} onDragEnd={() => setDrag(null)} title="Glisser pour déplacer" aria-hidden><GripVertical size={14} /></span>
                  <span className="mb-block-name">{LABEL[b.type]}</span>
                  <button type="button" aria-label="Monter" disabled={i === 0} onClick={() => move(b.id, -1)}><ArrowUp size={13} /></button>
                  <button type="button" aria-label="Descendre" disabled={i === blocks.length - 1} onClick={() => move(b.id, 1)}><ArrowDown size={13} /></button>
                  <button type="button" aria-label="Dupliquer" onClick={() => { const n = [...blocks]; const c = { ...structuredClone(b), id: nid() }; n.splice(i + 1, 0, c); set(n); setSel(c.id); }}><Copy size={13} /></button>
                  <button type="button" aria-label="Supprimer" onClick={() => { set(blocks.filter((x) => x.id !== b.id)); setSel(null); }}><Trash2 size={13} /></button>
                </div>
                <BlockView b={b} accent={d.accent} variables={variables} selected={sel === b.id} onChange={(p) => upd(b.id, p)} onPick={(cb) => setPick(() => cb)} />
              </div>
            ))}
          </div>
          <div className="mb-footer">JJD Consult SRL · Gieterijstraat 49, 1601 Ruisbroek · +32 2 887 92 39 · info@jjd-consult.be<br />Pied de page légal et lien de désinscription ajoutés automatiquement.</div>
        </div>
      </div>

      <aside className="mb-inspector" aria-label="Réglages">
        {selected ? <Inspector b={selected} onChange={(p) => upd(selected.id, p)} onPick={(cb) => setPick(() => cb)} /> : (
          <>
            <div className="mb-side-title">Style du mail</div>
            <label className="field"><span>Couleur principale (titres, boutons, liens)</span><input type="color" className="mb-color" value={d.accent} onChange={(e) => setDesign({ accent: e.target.value })} /></label>
            <label className="field"><span>Fond autour du mail</span><input type="color" className="mb-color" value={d.bg} onChange={(e) => setDesign({ bg: e.target.value })} /></label>
            <label className="row" style={{ gap: '0.4rem' }}><input type="checkbox" checked={d.header !== false} onChange={(e) => setDesign({ header: e.target.checked })} /> Bandeau JJD en haut</label>
            {d.header !== false && (
              <div className="field"><span>Image de bandeau (facultatif, 1200 × 300 conseillé)</span>
                <div className="row" style={{ gap: '0.4rem' }}>
                  <button type="button" className="btn small" onClick={() => setPick(() => (u: string) => setDesign({ headerImage: u }))}><ImageIcon size={13} aria-hidden /> Choisir</button>
                  {d.headerImage && <button type="button" className="btn ghost small" onClick={() => setDesign({ headerImage: undefined })}>Retirer</button>}
                </div></div>
            )}
            <p className="muted mb-hint">Cliquez sur un bloc du mail pour le modifier ; le texte se tape directement dedans.</p>
          </>
        )}
      </aside>

      {pick && <ImagePicker onClose={() => setPick(null)} onPick={(u) => { pick(u); setPick(null); }} />}
    </div>
  );
}

function BlockView({ b, accent, variables, selected, onChange, onPick }: { b: Block; accent: string; variables: Var[]; selected: boolean; onChange: (p: Partial<Block>) => void; onPick: (cb: (u: string) => void) => void }) {
  const ta = (a?: Align) => ({ textAlign: a ?? 'left' }) as React.CSSProperties;
  switch (b.type) {
    case 'heading':
      return <Editable ariaLabel="Titre" value={b.text} onChange={(v) => onChange({ text: v })} className="mb-h" style={{ ...ta(b.align), color: b.color ?? accent, fontSize: b.size === 'xl' ? 28 : b.size === 'm' ? 18 : 22 }} placeholder="Titre" />;
    case 'text':
      return <>{selected && <RichToolbar variables={variables} accent={accent} />}<Editable rich ariaLabel="Texte" value={b.html} onChange={(v) => onChange({ html: v })} className="mb-rich" style={ta(b.align)} placeholder="Tapez votre texte" /></>;
    case 'image':
      return (
        <div style={ta(b.align)}>
          {b.src ? <img src={b.src} alt={b.alt} style={{ width: `${b.width}%`, maxWidth: '100%', borderRadius: 6, display: 'inline-block' }} />
            : <button type="button" className="mb-img-empty" onClick={() => onPick((u) => onChange({ src: u }))}><ImageIcon size={22} aria-hidden /> Choisir une image</button>}
        </div>
      );
    case 'button':
      return <div style={ta(b.align)}><span className="mb-btn" style={{ background: b.color ?? accent }}>{b.label || 'Bouton'}</span></div>;
    case 'divider': return <hr className="mb-hr" />;
    case 'spacer': return <div className="mb-spacer" style={{ height: b.height }} aria-hidden />;
    case 'columns':
      return (
        <div className="mb-cols">
          {(['left', 'right'] as const).map((side) => {
            const c = b[side];
            return (
              <div key={side} className="mb-col">
                {c.src ? <img src={c.src} alt={c.alt} onClick={() => onPick((u) => onChange({ [side]: { ...c, src: u } } as Partial<Block>))} />
                  : <button type="button" className="mb-img-empty small" onClick={() => onPick((u) => onChange({ [side]: { ...c, src: u } } as Partial<Block>))}><ImageIcon size={18} aria-hidden /> Image</button>}
                {selected && <RichToolbar variables={variables} accent={accent} />}
                <Editable rich ariaLabel={`Texte colonne ${side === 'left' ? 'gauche' : 'droite'}`} value={c.html} onChange={(v) => onChange({ [side]: { ...c, html: v } } as Partial<Block>)} className="mb-rich" placeholder="Texte (facultatif)" />
              </div>
            );
          })}
        </div>
      );
    case 'html':
      // aperçu isolé (aucun script ne peut s'exécuter dans l'application)
      return <iframe className="mb-html-frame" title="Aperçu du HTML" sandbox="" srcDoc={`<body style="margin:0;font-family:Arial,sans-serif;font-size:15px;color:#1f2d27">${b.html}</body>`} />;
  }
}

function Inspector({ b, onChange, onPick }: { b: Block; onChange: (p: Partial<Block>) => void; onPick: (cb: (u: string) => void) => void }) {
  const AlignPick = ({ v }: { v?: Align }) => (
    <div className="seg" role="radiogroup" aria-label="Alignement">
      {([['left', AlignLeft, 'Gauche'], ['center', AlignCenter, 'Centre'], ['right', AlignRight, 'Droite']] as const).map(([a, Ic, l]) => (
        <button key={a} type="button" role="radio" aria-checked={(v ?? 'left') === a} aria-label={l} className={(v ?? 'left') === a ? 'on' : ''} onClick={() => onChange({ align: a } as Partial<Block>)}><Ic size={14} /></button>
      ))}
    </div>
  );
  return (
    <>
      <div className="mb-side-title">{LABEL[b.type]}</div>
      {b.type === 'heading' && <>
        <label className="field"><span>Taille</span><select className="select" value={b.size ?? 'l'} onChange={(e) => onChange({ size: e.target.value as 'xl' | 'l' | 'm' })}><option value="xl">Grand</option><option value="l">Moyen</option><option value="m">Petit</option></select></label>
        <div className="field"><span>Alignement</span><AlignPick v={b.align} /></div>
        <label className="field"><span>Couleur</span><input type="color" className="mb-color" value={b.color ?? '#174c39'} onChange={(e) => onChange({ color: e.target.value })} /></label>
      </>}
      {b.type === 'text' && <p className="muted mb-hint">Tapez directement dans le mail. La barre au-dessus du texte met en gras, ajoute un lien, une liste ou une variable (prénom, société…).</p>}
      {b.type === 'image' && <>
        <button type="button" className="btn" onClick={() => onPick((u) => onChange({ src: u }))}><ImageIcon size={14} aria-hidden /> {b.src ? 'Changer l’image' : 'Choisir une image'}</button>
        <label className="field"><span>Texte alternatif (lu si l’image est bloquée)</span><input className="input" value={b.alt} onChange={(e) => onChange({ alt: e.target.value })} placeholder="ex. Équipe JJD sur un chantier" /></label>
        <label className="field"><span>Largeur : {b.width} %</span><input type="range" min={20} max={100} step={5} value={b.width} onChange={(e) => onChange({ width: Number(e.target.value) })} /></label>
        <div className="field"><span>Alignement</span><AlignPick v={b.align} /></div>
        <label className="field"><span>Lien au clic (facultatif)</span><input className="input" value={b.href ?? ''} onChange={(e) => onChange({ href: e.target.value })} placeholder="https://…" /></label>
      </>}
      {b.type === 'button' && <>
        <label className="field"><span>Texte du bouton</span><input className="input" value={b.label} onChange={(e) => onChange({ label: e.target.value })} /></label>
        <label className="field"><span>Lien</span><input className="input" value={b.url} onChange={(e) => onChange({ url: e.target.value })} placeholder="https://… ou {{lien_rdv}}" /></label>
        <div className="mb-chips">{['{{lien_rdv}}', '{{lien_demo}}', 'mailto:commercial@jjd-consult.be', 'https://www.jjd-consult.be'].map((u) => <button key={u} type="button" className="chip" onClick={() => onChange({ url: u })}>{u.replace(/^https:\/\//, '')}</button>)}</div>
        <div className="field"><span>Alignement</span><AlignPick v={b.align} /></div>
        <label className="field"><span>Couleur</span><input type="color" className="mb-color" value={b.color ?? '#174c39'} onChange={(e) => onChange({ color: e.target.value })} /></label>
      </>}
      {b.type === 'spacer' && <label className="field"><span>Hauteur : {b.height} px</span><input type="range" min={8} max={96} step={4} value={b.height} onChange={(e) => onChange({ height: Number(e.target.value) })} /></label>}
      {b.type === 'columns' && (['left', 'right'] as const).map((side) => (
        <fieldset key={side} className="mb-fieldset"><legend>Colonne {side === 'left' ? 'gauche' : 'droite'}</legend>
          <div className="row" style={{ gap: '0.4rem' }}>
            <button type="button" className="btn small" onClick={() => onPick((u) => onChange({ [side]: { ...b[side], src: u } } as Partial<Block>))}>{b[side].src ? 'Changer l’image' : 'Ajouter une image'}</button>
            {b[side].src && <button type="button" className="btn ghost small" onClick={() => onChange({ [side]: { ...b[side], src: '' } } as Partial<Block>)}>Retirer</button>}
          </div>
          {b[side].src && <label className="field"><span>Texte alternatif</span><input className="input" value={b[side].alt} onChange={(e) => onChange({ [side]: { ...b[side], alt: e.target.value } } as Partial<Block>)} /></label>}
        </fieldset>
      ))}
      {b.type === 'html' && <>
        <label className="field"><span>Code HTML</span><textarea className="input mb-code" rows={14} spellCheck={false} value={b.html} onChange={(e) => onChange({ html: e.target.value })} /></label>
        <p className="muted mb-hint">Les scripts, formulaires et iframes sont retirés à l’enregistrement. Mettez les styles en ligne (style="…") : les messageries ignorent les feuilles de style. Les variables {'{{prenom}}'}, {'{{societe}}'}… fonctionnent aussi ici.</p>
      </>}
      {b.type === 'divider' && <p className="muted mb-hint">Un trait fin pour séparer deux parties.</p>}
    </>
  );
}
