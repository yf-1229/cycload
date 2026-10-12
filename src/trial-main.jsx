import React from 'react'
import ReactDOM from 'react-dom/client'
import TrialMapView from './components/TrialMapView.jsx'
import './trial.css'

ReactDOM.createRoot(document.getElementById('root')).render(<React.StrictMode>
  <main>
    <h1>地図試作</h1>
    <TrialMapView />
  </main>
</React.StrictMode>)
