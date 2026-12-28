import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import './index.css'

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)

// PWA: register the hand-written service worker in production builds only,
// so the dev server never serves a stale shell. The worker uses
// skipWaiting + clients.claim; when an updated worker takes control of a
// page that was already controlled, reload once to pick up the new shell
// instead of stranding the user on the old one.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  const hadController = Boolean(navigator.serviceWorker.controller)
  let reloading = false
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (hadController && !reloading) {
      reloading = true
      window.location.reload()
    }
  })
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {
      // No service worker (e.g. insecure origin): the app still works
      // online; offline shell caching is simply unavailable.
    })
  })
}
