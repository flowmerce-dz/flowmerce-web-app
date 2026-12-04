'use client'

import { createContext, useContext } from 'react'

/** Cookie de préférence d'affichage du menu (aucune donnée sensible). */
export const SIDEBAR_COOKIE = 'fm_sidebar'

/**
 * `collapsed` : menu réduit aux icônes. Toujours faux sous md, où le menu est
 * un tiroir qui s'ouvre en entier.
 */
export const SidebarContext = createContext<{ collapsed: boolean }>({ collapsed: false })

export function useSidebar() {
  return useContext(SidebarContext)
}
