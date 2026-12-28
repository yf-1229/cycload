import type { BuildEnv } from './types.ts'

/**
 * 本番の API エンドポイント。本番ビルドで VITE_API_ENDPOINT が未設定の
 * ときのデフォルトで、.env 無しでも本番デプロイできるようにするための値。
 * Worker とフロントは同一オリジン（cycload.branchead.com）で配信される。
 */
export const PRODUCTION_API_ENDPOINT = 'https://cycload.branchead.com'

/**
 * VITE_API_ENDPOINT の逃げ道の値。`demo` を指定すると明示的にデモモード
 * （エンドポイントなし・localStorage のみ）になる。
 */
export const DEMO_ENDPOINT_VALUE = 'demo'

/**
 * API エンドポイントの解決（純粋関数）。
 *
 * - `value` が `demo` なら空文字（明示的なデモモード）
 * - `value` があればそれを優先（末尾スラッシュ等は呼び出し側で処理）
 * - 未設定なら本番ビルド (`prod === true`) は PRODUCTION_API_ENDPOINT、
 *   開発時は空文字（従来どおりデモモード。開発中に本番 API へ誤投稿させないため）
 *
 * 空文字が「API 未設定（デモモード）」を意味するのは従来どおり。
 */
export function resolveApiEndpoint(value: string | null | undefined, prod: boolean): string {
  const trimmed = typeof value === 'string' ? value.trim() : ''
  if (trimmed === DEMO_ENDPOINT_VALUE) return ''
  if (trimmed) return trimmed
  return prod ? PRODUCTION_API_ENDPOINT : ''
}

/**
 * ビルド時環境変数から API エンドポイントを解決する。
 * `env` を渡した場合はその値だけを見る（テスト用）。渡さない場合は
 * `import.meta.env` を読む。どちらの場合も本番判定 (`import.meta.env.PROD`)
 * はビルドモードから取る。
 */
export function configuredApiEndpoint(env?: BuildEnv): string {
  // import.meta.env は必ず直接参照する。`const meta = import.meta` 経由の間接参照にすると
  // Vite のビルド時置換が効かず、ブラウザ実行時に env が undefined になって本番ビルドが
  // デモ扱いになる。Node（テスト）では import.meta.env 自体が undefined なので ?. で受ける。
  const prod = Boolean(import.meta.env?.PROD)
  const raw = env === undefined ? import.meta.env?.VITE_API_ENDPOINT : env?.VITE_API_ENDPOINT
  return resolveApiEndpoint(typeof raw === 'string' ? raw : undefined, prod)
}
