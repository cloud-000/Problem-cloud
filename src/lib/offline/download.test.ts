import { describe, expect, test } from "bun:test";
import { downloadFailureMessage, downloadOfflinePackage, type DownloadProgress } from "./download";
import { fixtureUuid } from "./fixtures";
import { createMemoryMediaStore } from "./media";
import { createMemoryStorage } from "./memory";
import { OfflineNetworkError } from "./network";
import { OfflineRepository } from "./repository";
import type { OfflineScope } from "./types";

const SCOPE: OfflineScope = {
    topic: ["G"],
    seriesIds: [],
    seriesScopes: {},
};

function makeRepository() {
    return new OfflineRepository({
        storage: createMemoryStorage(),
        media: createMemoryMediaStore(),
    });
}

describe("the offline download orchestrator", () => {
    test("claims the local account itself rather than assuming sync ran first", async () => {
        const repository = makeRepository();
        const userId = fixtureUuid("user-a");
        await downloadOfflinePackage({
            repository,
            userId,
            scope: SCOPE,
        }).catch(() => undefined);
        expect(await repository.getActiveUser()).toBe(userId);
    });

    test("refuses to download into a store another account owns", async () => {
        const repository = makeRepository();
        await repository.claimAccount(fixtureUuid("user-b"), "grace");
        const progress: DownloadProgress[] = [];
        await expect(
            downloadOfflinePackage({
                repository,
                userId: fixtureUuid("user-a"),
                scope: SCOPE,
                onProgress: (value) => progress.push(value),
            }),
        ).rejects.toThrow(/already holds another account's offline data/);
        expect(progress).toHaveLength(1);
        expect(progress[0]!.state).toBe("failed");
    });
});

describe("offline download failures", () => {
    test("asks an over-limit scope to be narrowed", () => {
        expect(
            downloadFailureMessage(
                new OfflineNetworkError(413, {
                    version: 2,
                    status: "error",
                    code: "batch_too_large",
                    retryable: false,
                    message: "The offline request could not be applied",
                }),
            ),
        ).toBe(
            "This download exceeds the 10,000-problem package limit. Choose a smaller amount or narrower filters, then try again.",
        );
    });

    test("explains authentication recovery", () => {
        expect(
            downloadFailureMessage(
                new OfflineNetworkError(401, {
                    version: 2,
                    status: "error",
                    code: "auth_required",
                    retryable: false,
                    message: "The offline request could not be applied",
                }),
            ),
        ).toContain("Sign in again");
    });
});
