import { useEffect, useRef } from 'react'
import { createTurnstileGate, type TurnstileGate } from '../../turnstile'

const SITE_KEY = '0x4AAAAAAA_K0T_2LZ0rgUtv'

/** The server challenge is created on demand; browser execution never asks for it. */
export function useExecutionAuthorization() {
  const containerRef = useRef<HTMLDivElement>(null)
  const gateRef = useRef<TurnstileGate | null>(null)

  useEffect(() => () => gateRef.current?.remove(), [])

  const authorize = async (): Promise<string> => {
    const gate = gateRef.current ??= createTurnstileGate({ sitekey: SITE_KEY })
    const token = await gate.getToken(containerRef.current)
    if (gate.mode === 'cloudflare' && !token)
      throw new Error('Could not complete bot check. Please try again.')
    return token
  }

  return { containerRef, authorize }
}
