import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { useAuth } from '@/contexts/AuthContext'
import { supabase } from '@/lib/supabase'
import type { MatchRow } from '@/types/database'
import { Card } from '@/components/Card'
import { formatDateForApp, formatHeure, formatTodayLocalYmd, isMatchSchedulePast } from '@/lib/format'

export function MyMatchesPage() {
  const { t } = useTranslation()
  const { user } = useAuth()
  const [rows, setRows] = useState<MatchRow[]>([])
  const [err, setErr] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    if (!user) return
    let cancelled = false
    ;(async () => {
      const todayYmd = formatTodayLocalYmd()
      const { data, error } = await supabase
        .from('matchs')
        .select('*')
        .eq('organisateur_id', user.id)
        .eq('statut', 'ouvert')
        .gte('date_match', todayYmd)
        .order('date_match', { ascending: false })
      if (!cancelled) {
        if (error) setErr(error.message)
        else {
          const open = (data ?? []) as MatchRow[]
          setRows(open.filter((m) => !isMatchSchedulePast(m.date_match, m.heure_match)))
        }
        setLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [user])

  if (loading) return <p className="text-zinc-500">{t('common.loading')}</p>

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold text-zinc-900">{t('my_matches.title')}</h1>
      <p className="text-sm text-zinc-500">{t('my_matches.subtitle')}</p>
      {err && <Card className="border-red-200 bg-red-50 text-sm text-red-800">{err}</Card>}
      {rows.length === 0 && (
        <Card>
          <p className="text-zinc-600">{t('my_matches.empty')}</p>
          <Link
            to="/matchs/nouveau"
            className="mt-2 inline-block text-sm font-semibold text-brand-700 hover:underline"
          >
            {t('my_matches.create_cta')}
          </Link>
        </Card>
      )}
      <ul className="space-y-2">
        {rows.map((m) => (
          <li key={m.id}>
            <Link to={`/matchs/${m.id}`}>
              <Card className="transition hover:border-brand-200">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium text-zinc-900">
                    {formatDateForApp(m.date_match)} · {formatHeure(m.heure_match)}
                  </span>
                  <span
                    className={`rounded-full px-2 py-0.5 text-xs font-semibold ${
                      m.statut === 'ouvert'
                        ? 'bg-emerald-50 text-emerald-800'
                        : 'bg-zinc-100 text-zinc-600'
                    }`}
                  >
                    {m.statut === 'ouvert' ? t('match_detail.status_open') : t('match_detail.status_done')}
                  </span>
                </div>
                <p className="mt-1 truncate text-sm text-zinc-500">{m.lieu}</p>
              </Card>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  )
}
