import type Stripe from "stripe";
import {
	convertPhaseItemToUpdateParams,
	convertPhaseToPhaseUpdateParams,
} from "./conversion";
import {
	type ActiveDiscount,
	haveSameDiscounts,
	resolvePhaseDiscounts,
} from "./discounts";
import type { ItemSelector, ScheduledPropertyUpdates } from "./types";

function getItemPriceId(
	item:
		| Stripe.SubscriptionSchedule.Phase.Item
		| Stripe.SubscriptionScheduleUpdateParams.Phase.Item,
): string | undefined {
	const { plan, price } = item;
	const priceId = typeof price === "string" ? price : price?.id;
	const planId = typeof plan === "string" ? plan : plan?.id;
	return priceId ?? planId;
}

export function getPhaseUpdateParamsFromExistingPhase(
	phase:
		| Stripe.SubscriptionSchedule.Phase
		| Stripe.SubscriptionScheduleUpdateParams.Phase,
	{
		propertiesToApply,
		startDate,
		endDate,
		discounts,
	}: {
		propertiesToApply?: Omit<
			ScheduledPropertyUpdates,
			"scheduled_at" | "selectItem"
		>;
		startDate?: number;
		endDate?: number | null;
		discounts?: Stripe.SubscriptionScheduleUpdateParams.Phase.Discount[];
	} = {},
): Stripe.SubscriptionScheduleUpdateParams.Phase {
	const phaseUpdateParams = convertPhaseToPhaseUpdateParams(phase);

	const { itemIndex, price, quantity, proration_behavior } =
		propertiesToApply ?? {};

	const hasItemLevelUpdate = price !== undefined || quantity !== undefined;

	if (hasItemLevelUpdate && phase.items.length > 1 && itemIndex === undefined) {
		throw new Error(
			`Phase has multiple items but no itemIndex was provided to target the update`,
		);
	}

	if (itemIndex !== undefined && hasItemLevelUpdate) {
		if (itemIndex < 0 || itemIndex >= phase.items.length) {
			throw new Error(
				`itemIndex ${itemIndex} is out of bounds for phase with ${phase.items.length} item(s)`,
			);
		}
	}

	const items = phase.items.map((item, index) => {
		const itemParams = convertPhaseItemToUpdateParams(item);
		const isTargetItem =
			phase.items.length === 1 && itemIndex === undefined
				? true
				: index === itemIndex;
		if (!isTargetItem) {
			return itemParams;
		}
		return {
			...itemParams,
			...(price && {
				plan: price,
				price: price,
			}),
			...(quantity !== undefined && {
				quantity,
			}),
		};
	});

	const result = {
		...phaseUpdateParams,
		items,
		...(startDate && { start_date: startDate }),
		end_date: endDate === null ? undefined : (endDate ?? phase.end_date),
		...(proration_behavior && { proration_behavior }),
		...(discounts && { discounts }),
	};
	return result;
}

export function assertPhasesAreContinuous(
	phases: Pick<
		Stripe.SubscriptionScheduleUpdateParams.Phase,
		"end_date" | "start_date"
	>[],
) {
	let lastPhaseEndDate: number | "now" | undefined;
	for (const phase of phases) {
		if (lastPhaseEndDate) {
			if (phase.start_date !== lastPhaseEndDate) {
				throw new Error(
					`Schedule continuity error: there is a gap between ${lastPhaseEndDate} and ${phase.start_date}`,
				);
			}
		}
		lastPhaseEndDate = phase.end_date;
	}
}

export function assertCurrentAndFuturePhasesHaveConsistentItemCount(
	phases: Stripe.SubscriptionSchedule.Phase[],
) {
	const now = Date.now() / 1000;
	const relevantPhases = phases.filter(
		(phase) => !phase.end_date || phase.end_date > now,
	);
	if (relevantPhases.length === 0) {
		return;
	}
	const expectedCount = relevantPhases[0].items.length;
	for (const phase of relevantPhases) {
		if (phase.items.length !== expectedCount) {
			throw new Error(
				`Current and future phases must all have the same number of items (expected ${expectedCount}, got ${phase.items.length})`,
			);
		}
	}
}

export function assertItemIndexInBounds(
	itemIndexes: number[],
	itemCount: number,
) {
	for (const itemIndex of itemIndexes) {
		if (itemIndex < 0 || itemIndex >= itemCount) {
			throw new Error(
				`itemIndex ${itemIndex} is out of bounds for phases with ${itemCount} item(s)`,
			);
		}
	}
}

export function assertHasNoPastPhases(
	phases: Pick<
		Stripe.SubscriptionScheduleUpdateParams.Phase,
		"end_date" | "start_date"
	>[],
) {
	for (const phase of phases) {
		if (
			phase.end_date &&
			(phase.end_date === "now" || phase.end_date < new Date().getTime() / 1000)
		) {
			throw new Error(
				`Phase ending at "${phase.end_date}" ends now or in the past, it will be rejected by Stripe`,
			);
		}
	}
}

function haveSameItems(
	a: Stripe.SubscriptionScheduleUpdateParams.Phase,
	b: Stripe.SubscriptionScheduleUpdateParams.Phase,
): boolean {
	if (a.items.length !== b.items.length) {
		return false;
	}
	const bQuantitiesByPriceId = new Map<string, number | undefined>();
	for (const itemB of b.items) {
		const priceId = getItemPriceId(itemB);
		if (priceId === undefined) {
			return false;
		}
		bQuantitiesByPriceId.set(priceId, itemB.quantity);
	}
	return a.items.every((itemA) => {
		const priceId = getItemPriceId(itemA);
		if (priceId === undefined || !bQuantitiesByPriceId.has(priceId)) {
			return false;
		}
		return bQuantitiesByPriceId.get(priceId) === itemA.quantity;
	});
}

/**
 * Merges adjacent phases that have the same properties
 * @param phases
 */
export function mergeAdjacentPhaseUpdates(
	phases: Stripe.SubscriptionScheduleUpdateParams.Phase[],
): Stripe.SubscriptionScheduleUpdateParams.Phase[] {
	const mergedPhases: Stripe.SubscriptionScheduleUpdateParams.Phase[] = [];
	let previousPhase: Stripe.SubscriptionScheduleUpdateParams.Phase | undefined;
	for (const phase of phases) {
		if (
			previousPhase &&
			phase.billing_cycle_anchor !== "phase_start" &&
			haveSameItems(previousPhase, phase) &&
			haveSameDiscounts(previousPhase, phase)
		) {
			previousPhase.end_date = phase.end_date;
		} else {
			mergedPhases.push(phase);
			previousPhase = phase;
		}
	}
	return mergedPhases;
}

/**
 * Returns an array of phases, without already past phases
 * @param phases
 */
export function removePastPhases(
	phases: Stripe.SubscriptionScheduleUpdateParams.Phase[],
): Stripe.SubscriptionScheduleUpdateParams.Phase[] {
	return phases.filter(
		(phase) =>
			phase.end_date === undefined ||
			(phase.end_date !== "now" &&
				phase.end_date > new Date().getTime() / 1000),
	);
}

export type NormalizedScheduledPropertyUpdates = Omit<
	ScheduledPropertyUpdates,
	"itemIndex" | "selectItem"
> & {
	target: number | ItemSelector;
};

function resolveTargetItemIndex(
	phase: Stripe.SubscriptionScheduleUpdateParams.Phase,
	target: number | ItemSelector,
): number {
	if (typeof target === "number") {
		return target;
	}
	const itemIndex = target(phase.items);
	if (
		!Number.isInteger(itemIndex) ||
		itemIndex < 0 ||
		itemIndex >= phase.items.length
	) {
		throw new Error(
			`Item selector returned ${itemIndex} for the phase starting at ${phase.start_date}, which has ${phase.items.length} item(s)`,
		);
	}
	return itemIndex;
}

/**
 * Groups property updates by their target, then compiles each group so the
 * latest update per item wins. Updates to distinct items remain independent.
 */
function compilePropertyUpdatesPerItem(
	propertyUpdates: NormalizedScheduledPropertyUpdates[],
): NormalizedScheduledPropertyUpdates[] {
	const groups = new Map<
		number | ItemSelector,
		NormalizedScheduledPropertyUpdates[]
	>();
	for (const update of propertyUpdates) {
		const existing = groups.get(update.target);
		if (existing) {
			existing.push(update);
		} else {
			groups.set(update.target, [update]);
		}
	}
	return [...groups.values()].map((group) =>
		group.reduce((acc, update) => ({ ...acc, ...update })),
	);
}

export function applyPropertyUpdatesOnNewPhases(
	phasesList: Stripe.SubscriptionScheduleUpdateParams.Phase[],
	propertyUpdates: NormalizedScheduledPropertyUpdates[],
) {
	const activePropertiesPerItem = new Map<
		number | ItemSelector,
		NormalizedScheduledPropertyUpdates
	>();
	return phasesList.map((phase) => {
		// Apply any property updates scheduled at the beginning of this phase,
		// grouped per target item so updates to distinct items don't overwrite each other.
		const updatesForThisPhase = propertyUpdates.filter(
			(propertyUpdate) => propertyUpdate.scheduled_at === phase.start_date,
		);
		const compiledUpdatesForThisPhase =
			compilePropertyUpdatesPerItem(updatesForThisPhase);
		for (const update of compiledUpdatesForThisPhase) {
			const existing = activePropertiesPerItem.get(update.target) ?? {
				scheduled_at: 0,
				target: update.target,
			};
			activePropertiesPerItem.set(update.target, {
				...existing,
				...update,
			});
		}

		// Targets are resolved on the phase as it stands before any update, so
		// that a selector never sees another update's price change.
		const resolvedUpdates = [...activePropertiesPerItem.values()].map(
			({ target, ...properties }) => ({
				...properties,
				itemIndex: resolveTargetItemIndex(phase, target),
			}),
		);

		let updatedPhase = phase;
		for (const propertiesToApply of resolvedUpdates) {
			updatedPhase = getPhaseUpdateParamsFromExistingPhase(updatedPhase, {
				propertiesToApply,
			});
		}
		return updatedPhase;
	});
}

/**
 * A phase that resets the billing cycle bills a fresh period when it starts:
 * copied onto the phases split from it, the reset would happen again at every
 * split, moving the renewal date with each scheduled update.
 */
function keepBillingCycle(
	phase: Stripe.SubscriptionScheduleUpdateParams.Phase,
): Stripe.SubscriptionScheduleUpdateParams.Phase {
	return { ...phase, billing_cycle_anchor: undefined };
}

export function buildPhaseListFromExistingPhasesAndPropertyUpdates(
	existingPhases: Stripe.SubscriptionSchedule.Phase[],
	propertyUpdates: ScheduledPropertyUpdates[],
	cancelAt: number | undefined,
	end_behavior: Stripe.SubscriptionSchedule.EndBehavior | null | undefined,
	activeDiscounts: ActiveDiscount[],
) {
	const newPhases: Stripe.SubscriptionScheduleUpdateParams.Phase[] = [];

	// Build a list of all timestamps ("bounds") at which we need to split the phases
	const phaseBounds = new Set<number>(
		existingPhases.reduce<number[]>(
			(acc, phase) => [...acc, phase.start_date, phase.end_date],
			[],
		),
	);

	// The cancellation timestamp will be a phase end
	if (cancelAt) {
		phaseBounds.add(cancelAt);
	}

	const propertyUpdateTimestamps = propertyUpdates.map(
		(update) => update.scheduled_at,
	);
	for (const propertyUpdate of propertyUpdates) {
		phaseBounds.add(propertyUpdate.scheduled_at);
	}
	let newPhasesBounds = [...phaseBounds].sort();

	// Drop any phase existing after cancellation
	if (cancelAt) {
		newPhasesBounds = newPhasesBounds.filter((bound) => bound <= cancelAt);
	}

	for (let i = 0; i < newPhasesBounds.length - 1; i++) {
		if (newPhasesBounds[i] === newPhasesBounds[i + 1]) {
			throw new Error(`Duplicate phase boundary: ${newPhasesBounds[i]}`);
		}
		const newPhaseBounds = {
			start_date: newPhasesBounds[i],
			end_date: newPhasesBounds[i + 1],
		};

		// Find the latest existing phase that started before the new phase
		// We'll use it as a basis to apply new property changes
		let latestPrecedingPhase = [...existingPhases]
			.reverse()
			.find(
				(existingPhase) =>
					existingPhase.start_date <= newPhaseBounds.start_date,
			);

		if (!latestPrecedingPhase) {
			// This means we're scheduling an update before the first existing phase
			// So we'll use the first existing phase as a basis
			latestPrecedingPhase = existingPhases.at(0);
		}

		if (!latestPrecedingPhase) {
			throw new Error(`No previous phase to base the new phase on`);
		}
		const discounts = resolvePhaseDiscounts(
			latestPrecedingPhase,
			activeDiscounts,
			newPhaseBounds.start_date,
		);
		const phase = getPhaseUpdateParamsFromExistingPhase(latestPrecedingPhase, {
			startDate: newPhaseBounds.start_date,
			endDate: newPhaseBounds.end_date,
			discounts,
		});
		const isSplitFromLatestPrecedingPhase =
			newPhaseBounds.start_date !== latestPrecedingPhase.start_date;
		newPhases.push(
			isSplitFromLatestPrecedingPhase ? keepBillingCycle(phase) : phase,
		);

		// If this phase ends on the last bound, and there is a property update on that bound, we need to add an extra phase
		const isLastPhase = newPhaseBounds.end_date === newPhasesBounds.at(-1);
		const isCurrentPhaseEndingWithAPropertyUpdate =
			propertyUpdateTimestamps.includes(newPhaseBounds.end_date);
		const isCurrentPhaseEndingWithCancellation =
			newPhaseBounds.end_date === cancelAt ||
			(end_behavior === "cancel" && isLastPhase);
		if (
			isLastPhase &&
			isCurrentPhaseEndingWithAPropertyUpdate &&
			!isCurrentPhaseEndingWithCancellation
		) {
			newPhases.push(
				keepBillingCycle(
					getPhaseUpdateParamsFromExistingPhase(latestPrecedingPhase, {
						startDate: newPhaseBounds.end_date,
						endDate: null,
						discounts: resolvePhaseDiscounts(
							latestPrecedingPhase,
							activeDiscounts,
							newPhaseBounds.end_date,
						),
					}),
				),
			);
		}
	}

	assertPhasesAreContinuous(newPhases);

	return newPhases;
}

export function printPhases(
	phases:
		| Stripe.SubscriptionScheduleUpdateParams.Phase[]
		| Stripe.SubscriptionSchedule.Phase[],
) {
	let index = 0;
	for (const phase of phases) {
		const start_date =
			phase.start_date === "now"
				? new Date()
				: new Date((phase.start_date ?? 0) * 1000);
		const end_date =
			phase.end_date === "now"
				? new Date()
				: phase.end_date
					? new Date(phase.end_date * 1000)
					: "∞";
		console.log(`Phase #${index} ${start_date} -> ${end_date}`);
		for (const item of phase.items) {
			console.log(`  ${item.plan} x ${item.quantity}`);
		}
		index += 1;
	}
}
