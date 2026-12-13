import { Component } from 'react'

// A render throw in one surface must not take the map with it. The route the
// rider drew lives in App's state, not in this panel, so a crashed sheet can be
// dropped and retried while the line and its points survive — without this, a
// missing import in one render path emptied the whole document (no map, no
// route, no way back but a reload). React has no hook equivalent, hence a class.
export default class ErrorBoundary extends Component {
  state = { error: null }

  static getDerivedStateFromError(error) {
    return { error }
  }

  componentDidCatch(error, info) {
    console.error('Cycload surface failed to render', error, info?.componentStack)
  }

  reset = () => this.setState({ error: null })

  render() {
    const { error } = this.state
    const { children, fallback } = this.props
    if (!error) return children
    return typeof fallback === 'function' ? fallback({ error, reset: this.reset }) : fallback
  }
}
