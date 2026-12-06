export async function register() {
  if(process.env.NEXT_RUNTIME === 'nodejs'){const {assertNativeRuntime}=await import('./server/runtime');assertNativeRuntime();}
  if(process.env.NEXT_RUNTIME === 'nodejs' && process.env.EPCERP_PLATFORM_OWNER === 'nextjs') {
    const {startVerification}=await import('./server/tenders/intake/verification');startVerification();
    const {startMaintenance}=await import('./server/tenders/intake/maintenance');startMaintenance();
  }
  if (process.env.NEXT_RUNTIME === "nodejs" && process.env.EPCERP_AUTH_OWNER === "nextjs") {
    const { initializeAuth } = await import("./server/auth/bootstrap");
    await initializeAuth();
    const { startCredentialMail } = await import("./server/auth/mail");
    startCredentialMail();
  }
  if (process.env.NEXT_RUNTIME === "nodejs" && process.env.EPCERP_PURCHASING_OWNER === "nextjs") {
    const { startAdvanceEmail } = await import("./server/purchasing/advances/email");
    startAdvanceEmail();
  }
  if (process.env.NEXT_RUNTIME === "nodejs" && process.env.EPCERP_TENDER_INTAKE_OWNER === "nextjs") {
    const { startPublisher } = await import("./server/tenders/intake/publisher");
    startPublisher();
  }
  if (process.env.NEXT_RUNTIME === "nodejs" && process.env.EPCERP_TSC_OWNER === "nextjs") {
    const { startWorker } = await import("./server/tenders/tsc/worker");
    startWorker();
  }
}
