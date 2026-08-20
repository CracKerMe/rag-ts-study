import { createRouter } from '@tanstack/react-router'

import { routeTree } from '@/routeTree.gen'

/**
 * 应用唯一的路由实例。路由树由 @tanstack/router-plugin 从 src/routes/ 自动生成
 * （routeTree.gen.ts 是产物，不要手改）。
 */
export const router = createRouter({
  routeTree,
  defaultPreload: 'intent',
  defaultStaleTime: 5000,
  scrollRestoration: true,
})

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router
  }
}
