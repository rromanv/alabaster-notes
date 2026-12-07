import { watch, type Ref } from 'vue'
import { useRoute } from 'vue-router'

import { focusHeading } from '@/lib/route-focus'

/**
 * Takes route focus for a heading that renders after its data is read (MR F9). The router
 * focuses headings that are already there; this covers the ones that arrive later.
 */
export function useRouteHeading(heading: Readonly<Ref<HTMLElement | null>>): void {
  const route = useRoute()
  watch(
    heading,
    (element) => {
      if (element !== null) focusHeading(element, route.path)
    },
    { flush: 'post' },
  )
}
