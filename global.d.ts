declare module '*.css' {
  const content: Record<string, string>
  export default content
}

declare module '*.svg' {
  const content: string
  export default content
}

declare module '*.png' {
  const content: string
  export default content
}

declare module '*/.open-next/worker.js' {
  const openNextWorker: {
    fetch(
      request: Request<unknown, IncomingRequestCfProperties<unknown>>,
      env: Record<string, unknown>,
      ctx: ExecutionContext
    ): Response | Promise<Response>
  }
  export default openNextWorker
}
