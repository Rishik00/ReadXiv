// Question (answered): why axios? Any specific reasons? Are there alternatives?
import axios from 'axios'

// In Electron, API runs on localhost; use baseURL so relative /api paths work
if (typeof window !== 'undefined' && window.electron?.apiUrl) {
  axios.defaults.baseURL = window.electron.apiUrl
}

import React from 'react'
import ReactDOM from 'react-dom/client'

// Bundle application fonts so the Electron app remains typographically stable offline.
import '@fontsource-variable/dm-sans/wght.css'
import '@fontsource-variable/dm-sans/wght-italic.css'
import '@fontsource-variable/fraunces/wght.css'
import '@fontsource-variable/fraunces/wght-italic.css'
import '@fontsource-variable/jetbrains-mono/wght.css'
import '@fontsource/source-sans-3/latin-400.css'
import '@fontsource/source-sans-3/latin-400-italic.css'
import '@fontsource/source-sans-3/latin-700.css'
import '@fontsource/atkinson-hyperlegible/latin-400.css'
import '@fontsource/atkinson-hyperlegible/latin-400-italic.css'
import '@fontsource/atkinson-hyperlegible/latin-700.css'

import App from './App.jsx'
import { IS_IPAD } from './lib/device'

// Lets CSS scope touch-only styles with [data-device='ipad'].
if (IS_IPAD) document.documentElement.setAttribute('data-device', 'ipad')
import './index.css'

// Question (answered): Is this necessary? What are we doing with this? 
// Question (answered): does this need to be inside the lib folder? What's the JS way of doing this? In python i'd just have a utils folder.
import { setupAxiosInstrumentation, setupGlobalErrorInstrumentation } from './lib/instrumentation'

// Review (answered): do we need a new component for this? Is this the Normal Error page when something goes wrong in the app? 
// Review (answered): on that topic, does the client side have an error page that shows stuff when something goes wrong? As far as I have seen it's not there (because i haven't seen it while using the product)
import InstrumentationErrorBoundary from './components/InstrumentationErrorBoundary'

setupAxiosInstrumentation()
setupGlobalErrorInstrumentation()

ReactDOM.createRoot(document.getElementById('root')).render(
  // Question (answered): what does react strict mode do? Teach me
  <React.StrictMode>
    <InstrumentationErrorBoundary>
      <App />
    </InstrumentationErrorBoundary>
  </React.StrictMode>,
)
