import ReactDOM from 'react-dom/client'
import { RouterProvider } from '@tanstack/react-router'

import { router } from '@/app/router'
import '@/app/styles/globals.css'

const rootElement = document.getElementById('app')

if (!rootElement) throw new Error('找不到挂载点 #app，检查 index.html')

if (!rootElement.innerHTML) {
  ReactDOM.createRoot(rootElement).render(<RouterProvider router={router} />)
}
