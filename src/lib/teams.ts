/**
 * Équipes unifiées sur `equipes` + `equipe_membres` (hub, défis, tournois, matchs).
 * Ancien système `teams`/`team_members` abandonné : une seule source de vérité.
 */
import { supabase } from '@/lib/supabase'
import type { MatchRow, TeamMemberRow, TeamRow } from '@/types/database'

export const TEAMS_TABLE = 'equipes' as const
export const TEAM_MEMBERS_TABLE = 'equipe_membres' as const
export const MATCH_HOME_TEAM_COL = 'equipe_domicile_id' as const
export const MATCH_AWAY_TEAM_COL = 'equipe_exterieur_id' as const

export type { TeamRow, TeamMemberRow }
export type MemberWithProfile = TeamMemberRow & {
  profiles: { pseudo: string | null; id: string } | null
}

function toTeamRow(e: Record<string, unknown>): TeamRow {
  return {
    id: String(e.id),
    name: String(e.nom ?? ''),
    city: typeof e.ville === 'string' ? e.ville : '',
    logo_url: typeof e.logo_url === 'string' ? e.logo_url : null,
    color_primary: typeof e.couleur_principale === 'string' ? e.couleur_principale : null,
    color_secondary: typeof e.couleur_secondaire === 'string' ? e.couleur_secondaire : null,
    stadium: typeof e.stade === 'string' ? e.stade : null,
    invite_code: typeof e.code_invitation === 'string' ? e.code_invitation : '',
    created_by: typeof e.capitaine_id === 'string' ? e.capitaine_id : '',
    created_at: typeof e.created_at === 'string' ? e.created_at : '',
    points: typeof e.points === 'number' ? e.points : 0,
  }
}

function randomInviteCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  let s = ''
  for (let i = 0; i < 8; i++) s += chars[Math.floor(Math.random() * chars.length)]
  return s
}

export async function createTeam(input: {
  name: string; city: string; logoUrl: string | null
  colorPrimary: string; colorSecondary: string; stadium: string; createdBy: string
}): Promise<{ team: TeamRow | null; error: Error | null }> {
  let code = randomInviteCode()
  for (let attempt = 0; attempt < 5; attempt++) {
    const { data, error } = await supabase.from(TEAMS_TABLE).insert({
      nom: input.name.trim(), ville: input.city.trim() || null,
      logo_url: input.logoUrl?.trim() || null,
      couleur_principale: input.colorPrimary, couleur_secondaire: input.colorSecondary,
      stade: input.stadium.trim() || null, code_invitation: code, capitaine_id: input.createdBy,
    }).select().single()
    if (!error && data) {
      const team = toTeamRow(data as Record<string, unknown>)
      const { error: memErr } = await supabase.from(TEAM_MEMBERS_TABLE).insert({
        equipe_id: team.id, joueur_id: input.createdBy, role: 'capitaine',
      })
      if (memErr) return { team: null, error: new Error(memErr.message) }
      return { team, error: null }
    }
    if (error?.code === '23505') { code = randomInviteCode(); continue }
    return { team: null, error: new Error(error?.message ?? 'insert team failed') }
  }
  return { team: null, error: new Error('invite_code collision') }
}

export async function joinTeamByCode(code: string, profileId: string): Promise<{ teamId: string | null; error: Error | null }> {
  const clean = code.trim().toUpperCase().replace(/\s+/g, '')
  const { data: team, error: findErr } = await supabase
    .from(TEAMS_TABLE).select('id').eq('code_invitation', clean).maybeSingle()
  if (findErr) return { teamId: null, error: new Error(findErr.message) }
  if (!team) return { teamId: null, error: new Error('code_not_found') }
  const { error: insErr } = await supabase.from(TEAM_MEMBERS_TABLE).insert({
    equipe_id: team.id, joueur_id: profileId, role: 'membre',
  })
  if (insErr) {
    if (insErr.code === '23505') return { teamId: null, error: new Error('already_member') }
    return { teamId: null, error: new Error(insErr.message) }
  }
  return { teamId: team.id, error: null }
}

export async function fetchTeamsForUser(profileId: string): Promise<TeamRow[]> {
  const { data: links, error } = await supabase
    .from(TEAM_MEMBERS_TABLE).select('equipe_id').eq('joueur_id', profileId)
  if (error || !links?.length) return []
  const ids = [...new Set(links.map((l) => (l as { equipe_id: string }).equipe_id))]
  const { data: teams } = await supabase.from(TEAMS_TABLE).select('*').in('id', ids)
  return ((teams ?? []) as Record<string, unknown>[]).map(toTeamRow)
}

export async function fetchTeamMembers(teamId: string): Promise<MemberWithProfile[]> {
  const { data: rows, error } = await supabase.from(TEAM_MEMBERS_TABLE).select('*').eq('equipe_id', teamId)
  if (error || !rows?.length) return []
  const ids = (rows as { joueur_id: string }[]).map((r) => r.joueur_id)
  const { data: profs } = await supabase.from('profiles').select('id, pseudo').in('id', ids)
  const map = new Map((profs ?? []).map((p) => [p.id, p]))
  return (rows as { equipe_id: string; joueur_id: string; role: string | null; date_adhesion: string | null }[]).map((row) => {
    const p = map.get(row.joueur_id)
    return {
      id: `${row.equipe_id}:${row.joueur_id}`, team_id: row.equipe_id, profile_id: row.joueur_id,
      role: row.role, joined_at: row.date_adhesion ?? '',
      profiles: p ? { id: p.id, pseudo: p.pseudo } : null,
    }
  })
}

export async function countTeamMatches(teamId: string): Promise<number> {
  const { data } = await supabase.from(TEAMS_TABLE).select('nb_matchs').eq('id', teamId).maybeSingle()
  return (data as { nb_matchs: number | null } | null)?.nb_matchs ?? 0
}

export async function fetchTeamsLeaderboard(limit = 10): Promise<TeamRow[]> {
  const { data } = await supabase.from(TEAMS_TABLE).select('*')
    .order('points', { ascending: false }).order('nb_victoires', { ascending: false }).limit(limit)
  return ((data ?? []) as Record<string, unknown>[]).map(toTeamRow)
}

export async function fetchUserTeamsForSelect(profileId: string): Promise<{ id: string; name: string }[]> {
  const teams = await fetchTeamsForUser(profileId)
  return teams.map((t) => ({ id: t.id, name: t.name }))
}

export async function attachTeamsToMatch(matchId: string, homeId: string | null, awayId: string | null): Promise<{ error: Error | null }> {
  const payload: Pick<MatchRow, 'equipe_domicile_id' | 'equipe_exterieur_id'> = {
    equipe_domicile_id: homeId, equipe_exterieur_id: awayId,
  }
  const { error } = await supabase.from('matchs').update(payload).eq('id', matchId)
  return { error: error ? new Error(error.message) : null }
}
