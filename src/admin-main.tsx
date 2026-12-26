import React from 'react'
import ReactDOM from 'react-dom/client'
import Admin from './Admin.tsx'
import './styles/branchead.css'
import './index.css'

const rootElement = document.getElementById('root')
if (!rootElement) throw new Error('missing #root element')
ReactDOM.createRoot(rootElement).render(<React.StrictMode><Admin /></React.StrictMode>)
