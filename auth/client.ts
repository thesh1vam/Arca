/**
 * Arca Client-Side Authentication (Phase 11.7)
 *
 * Provides React hooks and client-side actions for Google OAuth sign-in,
 * session monitoring, and sign-out.
 */

'use client'

import { createAuthClient } from 'better-auth/react'

export const authClient = createAuthClient()

export const { useSession, signOut } = authClient

/**
 * Initiates the Google OAuth 2.0 flow via Better Auth.
 * Redirects the user's browser to the Google OAuth consent screen.
 */
export async function signInWithGoogle(callbackURL = '/') {
  return authClient.signIn.social({
    provider: 'google',
    callbackURL,
  })
}
