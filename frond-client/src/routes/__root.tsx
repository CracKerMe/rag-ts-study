import { Link, Outlet, createRootRoute } from '@tanstack/react-router'

export const Route = createRootRoute({
  component: RootComponent,
  notFoundComponent: NotFound,
})

function RootComponent() {
  return <Outlet />
}

function NotFound() {
  return (
    <main className="route-error">
      <div>
        <h1>页面不存在</h1>
        <p>这个地址没有对应的前端路由。</p>
        <Link to="/">返回 RAG Playground</Link>
      </div>
    </main>
  )
}
