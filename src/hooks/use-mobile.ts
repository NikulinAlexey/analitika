import * as React from "react"

const MOBILE_BREAKPOINT = 768
const mobileQuery = () => window.matchMedia(`(max-width: ${MOBILE_BREAKPOINT - 1}px)`)

export function useIsMobile() {
  const [isMobile, setIsMobile] = React.useState<boolean>(() => mobileQuery().matches)

  React.useEffect(() => {
    const mql = mobileQuery()
    const onChange = (event: MediaQueryListEvent) => setIsMobile(event.matches)
    mql.addEventListener("change", onChange)
    setIsMobile(mql.matches)
    return () => mql.removeEventListener("change", onChange)
  }, [])

  return isMobile
}
