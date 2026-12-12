export function GET() { return Response.json({mode:'disabled'}); }
export function POST() { return Response.json({error:'Checkout is not configured.'},{status:503}); }
