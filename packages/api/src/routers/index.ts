import type { RouterClient } from "@orpc/server";

import { protectedProcedure, publicProcedure } from "../index";
import { accountsRouter } from "./accounts";
import { adminRouter } from "./admin";
import { analyticsRouter } from "./analytics";
import { axioRouter } from "./axio";
import { banksRouter } from "./banks";
import { cardsRouter } from "./cards";
import { categoriesRouter } from "./categories";
import { changesRouter } from "./changes";
import { currencyRouter } from "./currency";
import { exportRouter } from "./export";
import { formatsRouter } from "./formats";
import { importRouter } from "./import";
import { ingestRouter } from "./ingest";
import { lockRouter } from "./lock";
import { networthRouter } from "./networth";
import { notificationsRouter } from "./notifications";
import { overridesRouter } from "./overrides";
import { peopleRouter } from "./people";
import { planRouter } from "./plan";
import { reconcileRouter } from "./reconcile";
import { rulesRouter } from "./rules";
import { setupRouter } from "./setup";
import { spendingRouter } from "./spending";
import { splitsRouter } from "./splits";
import { taxRouter } from "./tax";
import { taxFilesRouter } from "./tax-files";
import { tokensRouter } from "./tokens";

export const appRouter = {
	healthCheck: publicProcedure.handler(() => {
		return "OK";
	}),
	privateData: protectedProcedure.handler(({ context }) => {
		return {
			message: "This is private",
			user: context.session?.user,
		};
	}),
	admin: adminRouter,
	lock: lockRouter,
	analytics: analyticsRouter,
	banks: banksRouter,
	cards: cardsRouter,
	categories: categoriesRouter,
	rules: rulesRouter,
	plan: planRouter,
	people: peopleRouter,
	networth: networthRouter,
	notifications: notificationsRouter,
	currency: currencyRouter,
	reconcile: reconcileRouter,
	overrides: overridesRouter,
	spending: spendingRouter,
	axio: axioRouter,
	splits: splitsRouter,
	tax: taxRouter,
	taxFiles: taxFilesRouter,
	import: importRouter,
	ingest: ingestRouter,
	formats: formatsRouter,
	accounts: accountsRouter,
	export: exportRouter,
	setup: setupRouter,
	tokens: tokensRouter,
	changes: changesRouter,
};
export type AppRouter = typeof appRouter;
export type AppRouterClient = RouterClient<typeof appRouter>;
