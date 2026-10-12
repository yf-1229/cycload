import React from 'react'
import ReactDOM from 'react-dom/client'

// Phase 1試作エントリ: 地図初期化はTask 2のTrialMapViewが所有する。
ReactDOM.createRoot(document.getElementById('root')).render(<React.StrictMode>
  <main>
    <h1>地図試作</h1>
    <div id="trial-map" />
  </main>
</React.StrictMode>)
