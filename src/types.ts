import type Stripe from "stripe";

/**
 * Returns the index, in the given phase items, of the item an update targets.
 * Called once per phase the update applies to, so the target can sit at a
 * different position, or next to different items, from one phase to the other.
 */
export type ItemSelector = (
	items: Stripe.SubscriptionScheduleUpdateParams.Phase.Item[],
) => number;

export type ScheduledPropertyUpdates = {
	/** Position of the targeted item, the same in every current and future phase. */
	itemIndex?: number;
	/**
	 * Alternative to `itemIndex` for schedules whose phases don't all hold the
	 * same items. Updates sharing a selector target the same item.
	 */
	selectItem?: ItemSelector;
	quantity?: number;
	price?: string;
	coupon?: string;
	proration_behavior?: Stripe.SubscriptionScheduleUpdateParams.Phase.ProrationBehavior;
	scheduled_at: number;
};
