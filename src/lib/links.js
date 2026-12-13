// The one public place for product feedback (#52). The per-report 通報 flow only
// asks an operator to moderate one post, so it is not a route for "this button
// is confusing". Two JS entries render this link (the app's menu and the
// prototype page's brand line), and terms.html / privacy.html / docs/usage.md
// repeat the URL literally because they are static files that cannot import it;
// links.test.js reads those four files back, so the copies cannot drift.
export const FEEDBACK_URL = 'https://github.com/yf-1229/cycload/issues'

// The rider-facing how-to (docs/usage.md) is the long version of what the intro
// card summarises: posting, confirming, drawing a route, and the rules that go
// with them. It lives in the repository because it is written for riders, not
// operators, and the app never linked it — the numbered steps were the only
// explanation a visitor got. Rendered by GitHub, so it needs no build step.
export const USAGE_URL = 'https://github.com/yf-1229/cycload/blob/main/docs/usage.md'
