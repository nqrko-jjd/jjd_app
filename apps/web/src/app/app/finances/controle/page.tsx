'use client';
import { Fragment, useState } from 'react';
import Link from 'next/link';
import { CheckCircle2, ShieldAlert, AlertTriangle, Info, RefreshCw } from 'lucide-react';
import { useApi } from '@/lib/use-api';
import { PageHead, Money } from '@/lib/ui';
import { SkeletonRows, ErrorState } from '@/components/States';

interface CheckItem { label: string; detail?: string; amount?: number; href?: string }
interface NumberCheck { key: string; label: string; why: string; severity: 'error' | 'warning' | 'info'; count: number; amount?: number; items: CheckItem[] }
interface ChecksResponse { generatedAt: string; year: number; checks: NumberCheck[] }

const SEVERITY = {
  error: { label: 'À corriger', tone: 'crit', Icon: ShieldAlert },
  warning: { label: 'À vérifier', tone: 'warn', Icon: AlertTriangle },
  info: { label: 'Pour info', tone: 'plain', Icon: Info },
} as const;

/** Contrôle des chiffres : vérifie que les totaux concordent et liste les lignes qui les faussent (lecture seule). */
export default function NumberChecksPage() {
  const [refresh, setRefresh] = useState(0);
  const { data, loading, error, reload } = useApi<ChecksResponse>(`/api/finance/checks${refresh ? `?refresh=1&n=${refresh}` : ''}`);
  const [open, setOpen] = useState<string | null>(null);
  const checks = data?.checks ?? [];
  const problems = checks.filter((c) => c.count > 0 && c.severity !== 'info');
  const generated = data ? new Date(data.generatedAt).toLocaleString('fr-BE', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Brussels' }) : '';

  return <>
    <PageHead eyebrow="Finances" title="Contrôle des chiffres"
      sub="Vérifie que les totaux de l'app concordent et liste les lignes qui les faussent, avec un lien vers chacune. Rien n'est modifié ici."
      action={<button className="btn" disabled={loading} onClick={() => setRefresh((n) => n + 1)}><RefreshCw size={16} /> Relancer</button>} />
    {error && <ErrorState message={error} onRetry={reload} />}
    {loading && !data && <SkeletonRows rows={8} />}
    {data && <>
      <p className="muted" style={{ marginBottom: '1rem' }}>
        {problems.length === 0 ? <><CheckCircle2 size={16} style={{ verticalAlign: '-3px', color: 'var(--ok)' }} /> Aucun écart à corriger.</> : `${problems.length} contrôle${problems.length > 1 ? 's' : ''} à traiter.`}
        {' '}Données de {data.year - 1} et {data.year} · calculé le {generated}.
      </p>
      <div className="card tbl-wrap"><table className="tbl">
        <thead><tr><th>Contrôle</th><th>État</th><th style={{ textAlign: 'right' }}>Lignes</th><th style={{ textAlign: 'right' }}>Montant</th><th /></tr></thead>
        <tbody>
          {checks.map((c) => {
            const s = SEVERITY[c.severity];
            const ok = c.count === 0;
            return <Fragment key={c.key}>
              <tr>
                <td><strong>{c.label}</strong><div className="muted" style={{ maxWidth: '56ch' }}>{c.why}</div></td>
                <td>{ok ? <span className="badge ok">OK</span> : <span className={`badge ${s.tone}`}><s.Icon size={13} style={{ verticalAlign: '-2px' }} /> {s.label}</span>}</td>
                <td className="tnum" style={{ textAlign: 'right' }}>{c.count}</td>
                <td className="tnum" style={{ textAlign: 'right' }}>{c.amount != null && !ok ? <Money value={c.amount} /> : '—'}</td>
                <td>{!ok && <button className="btn" aria-expanded={open === c.key} onClick={() => setOpen(open === c.key ? null : c.key)}>{open === c.key ? 'Fermer' : 'Voir'}</button>}</td>
              </tr>
              {open === c.key && <tr><td colSpan={5} style={{ background: 'var(--surface-2)', padding: '0.75rem 1rem' }}>
                <table className="tbl"><tbody>
                  {c.items.map((i, n) => <tr key={n}>
                    <td>{i.href ? <Link href={i.href}>{i.label}</Link> : i.label}</td>
                    <td className="muted">{i.detail}</td>
                    <td className="tnum" style={{ textAlign: 'right' }}>{i.amount != null ? <Money value={i.amount} /> : ''}</td>
                  </tr>)}
                </tbody></table>
                {c.count > c.items.length && <p className="muted" style={{ marginTop: '.5rem' }}>Les {c.items.length} premières lignes sur {c.count}.</p>}
              </td></tr>}
            </Fragment>;
          })}
        </tbody>
      </table></div>
    </>}
  </>;
}
