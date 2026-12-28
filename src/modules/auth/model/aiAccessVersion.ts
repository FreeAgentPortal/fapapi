import { Schema } from 'mongoose';

// Persist the boundary in the same write as the entitlement change.
// An inactive period still invalidates old grants when no agent made a call.
export function trackAiAccess(schema: Schema<any>, kind: 'plan' | 'feature' | 'billing') {
  schema.add({ aiAccessVersion: { type: Number, default: 0, select: false } });
  const isFeature = (item: any) => String(item?._id ?? item) === process.env.FAP_MCP_FEATURE_ID;
  function invalidates(values: any) {
    if (kind === 'feature') return 'isActive' in values && !values.isActive;
    if (kind === 'plan')
      return (
        ('isActive' in values && !values.isActive) ||
        ('features' in values && !(Array.isArray(values.features) && values.features.some(isFeature)))
      );
    return (
      'plan' in values ||
      ('status' in values && !['active', 'trialing'].includes(values.status)) ||
      values.needsUpdate === true ||
      values.pendingRemoval === true
    );
  }
  // If an elapsed cancellation or downgrade is cleared between agent calls,
  // preserve the boundary independently of the eventual billing status.
  async function clearsElapsedTerm(model: any, filter: object, values: any, session: any) {
    if (kind !== 'billing') return false;
    const elapsed = [];
    if ('pendingCancellation' in values && !values.pendingCancellation)
      elapsed.push({ pendingCancellation: true, nextBillingDate: { $lte: new Date() } });
    if ('scheduledPlanChange' in values || 'scheduledPlanChange.effectiveDate' in values)
      elapsed.push({ 'scheduledPlanChange.effectiveDate': { $lte: new Date() } });
    return elapsed.length && (await model.exists({ $and: [filter, { $or: elapsed }] }).session(session ?? null));
  }
  schema.pre('save', async function (this: any) {
    if (this.isNew || !process.env.FAP_MCP_FEATURE_ID) return;
    const changes = Object.fromEntries(this.directModifiedPaths().map((key: string) => [key, this.get(key)]));
    if (kind === 'plan' && this.isModified('features')) changes.features = this.get('features');
    if (
      invalidates(changes) ||
      (await clearsElapsedTerm(this.constructor, { _id: this._id }, changes, this.$session()))
    )
      this.$inc('aiAccessVersion', 1);
  });
  schema.pre(['updateOne', 'updateMany', 'findOneAndUpdate'], async function (this: any) {
    const update = this.getUpdate();
    if (!update || !process.env.FAP_MCP_FEATURE_ID) return;
    const values = { ...update, ...update.$set };
    for (const key of Object.keys(update.$unset || {})) values[key] = null;
    const pull = update.$pull?.features;
    const removesFeature =
      kind === 'plan' &&
      (isFeature(pull) ||
        pull?.$in?.some(isFeature) ||
        update.$pullAll?.features?.some(isFeature) ||
        update.$pop?.features ||
        Object.keys(values).some((k) => k.startsWith('features.')) ||
        (pull && typeof pull === 'object' && !pull._id && !pull.$in));
    if (
      invalidates(values) ||
      removesFeature ||
      (await clearsElapsedTerm(this.model, this.getFilter(), values, this.getOptions().session))
    ) {
      update.$inc = { ...update.$inc, aiAccessVersion: 1 };
      this.setUpdate(update);
    }
  });
}
