import { getCurrentSession } from "@/lib/session";
import { authorize, controlCustody, currentCollectionCode, custodyView, findCustody, managerAction, receiptCredentials, returnCustody, storeCustody, verifyIdForReturn } from "@/lib/pilot/custody";
import { assertOrigin, failure, jsonBody, limit, PilotError } from "@/lib/pilot/security";
type Context = { params: Promise<{ id: string }> };
export async function GET(_request: Request, { params }: Context) {
  try {
    const { actor } = await authorize(await getCurrentSession());
    const record = await findCustody(actor, (await params).id);
    // The current collection code goes only to this venue's authorized
    // operator, and only while STORED — so a reprint is possible without
    // rotating the coupon. Never in the public receipt or custodyView.
    const collectionCode = record.state === "STORED" ? await currentCollectionCode(actor, record._id) : undefined;
    return Response.json({ record: custodyView(record), receiptPath: receiptCredentials(record).receiptPath, ...(collectionCode ? { collectionCode } : {}) });
  } catch (error) { return failure(error); }
}
export async function POST(request: Request, { params }: Context) {
  try {
    assertOrigin(request);
    const { actor } = await authorize(await getCurrentSession());
    await limit("custody-action", actor.operatorId, 30);
    const id = (await params).id, { action, ...body } = await jsonBody(request, 7_100_000);
    if (action === "store") return Response.json({ record: await storeCustody(actor, id, body) });
    if (action === "return") return Response.json(await returnCustody(actor, id, body));
    if (action === "verify-id") return Response.json(await verifyIdForReturn(actor, id, body));
    if (["replace", "payment", "resolve"].includes(action)) return Response.json(await managerAction(actor, id, { action, ...body }));
    if (["cancel", "incident"].includes(action)) return Response.json({ record: await controlCustody(actor, id, { action, ...body }) });
    throw new PilotError(400, "ACTION", "Unknown custody action");
  } catch (error) { return failure(error); }
}
