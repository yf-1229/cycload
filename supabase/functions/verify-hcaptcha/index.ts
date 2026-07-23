import { serve } from 'https://deno.land/std@0.224.0/http/server.ts'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ success: false, error: 'Method not allowed' }), {
      status: 405,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  }

  const secret = Deno.env.get('HCAPTCHA_SECRET')
  if (!secret) {
    return new Response(JSON.stringify({ success: false, error: 'HCAPTCHA_SECRET is not set' }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  }

  let payload: { token?: string, remoteip?: string | null }
  try {
    const text = await req.text()
    payload = JSON.parse(text)
  } catch {
    return new Response(JSON.stringify({ success: false, error: 'Invalid JSON body' }), {
      status: 400,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  }

  if (!payload.token) {
    return new Response(JSON.stringify({ success: false, error: 'token is required' }), {
      status: 400,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  }

  const formData = new URLSearchParams({
    secret,
    response: payload.token,
  })
  if (payload.remoteip) {
    formData.set('remoteip', payload.remoteip)
  }

  let verifyResponse: Response
  try {
    verifyResponse = await fetch('https://hcaptcha.com/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: formData,
    })
  } catch {
    return new Response(JSON.stringify({ success: false, error: 'Failed to reach hCaptcha API' }), {
      status: 502,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  }

  const verifyResult = await verifyResponse.json()
  return new Response(JSON.stringify({
    success: Boolean(verifyResult.success),
    challenge_ts: verifyResult.challenge_ts ?? null,
    hostname: verifyResult.hostname ?? null,
    'error-codes': Array.isArray(verifyResult['error-codes']) ? verifyResult['error-codes'] : [],
  }), {
    status: verifyResponse.ok ? 200 : 502,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
})
