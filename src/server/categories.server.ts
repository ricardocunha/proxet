import { and, eq, inArray } from "drizzle-orm";
import { db, schema } from "#/db";
import { ownedEntityExists } from "#/server/ownership.server";

export interface DeleteCategoryInput {
  id: string;
  reassignToCategoryId?: string | null;
}

export async function deleteCategoryForUser(
  userId: string,
  data: DeleteCategoryInput,
): Promise<{ error: string } | { success: true }> {
  // One transaction: every check runs before the first write, and a failure
  // rolls every write back. It first locks the user's row, the same lock
  // createBudgetForUser takes, so a budget create on a category of this
  // subtree runs wholly before or wholly after the delete.
  return db.transaction(async (tx): Promise<{ error: string } | { success: true }> => {
    await tx
      .select({ id: schema.users.id })
      .from(schema.users)
      .where(eq(schema.users.id, userId))
      .for("update");

    if (!(await ownedEntityExists("category", userId, data.id, tx))) {
      return { error: "Category not found" };
    }

    // Collect all descendant category IDs (children, grandchildren, etc.)
    const allDescendantIds: string[] = [];

    async function collectChildren(parentId: string): Promise<void> {
      const children = await tx
        .select({ id: schema.categories.id })
        .from(schema.categories)
        .where(
          and(
            eq(schema.categories.parent_id, parentId),
            eq(schema.categories.user_id, userId),
          ),
        );
      for (const child of children) {
        allDescendantIds.push(child.id);
        await collectChildren(child.id);
      }
    }

    await collectChildren(data.id);

    // All category IDs that will be deleted (descendants + target)
    const allIdsToDelete = [...allDescendantIds, data.id];

    if (data.reassignToCategoryId) {
      if (data.reassignToCategoryId === data.id) {
        return {
          error: "Cannot reassign transactions to the category being deleted",
        };
      }
      // A subcategory is deleted with its parent, so it cannot be the target.
      if (allDescendantIds.includes(data.reassignToCategoryId)) {
        return {
          error:
            "Cannot reassign transactions to a subcategory of the category being deleted",
        };
      }
      const target = await tx
        .select({ id: schema.categories.id })
        .from(schema.categories)
        .where(
          and(
            eq(schema.categories.id, data.reassignToCategoryId),
            eq(schema.categories.user_id, userId),
          ),
        )
        .limit(1);
      if (target.length === 0) {
        return { error: "Reassignment target category does not exist" };
      }

      // Reassign transactions from deleted categories to the target
      await tx
        .update(schema.transactions)
        .set({ category_id: data.reassignToCategoryId })
        .where(
          and(
            inArray(schema.transactions.category_id, allIdsToDelete),
            eq(schema.transactions.user_id, userId),
          ),
        );
    } else {
      // Reset category_id on transactions that reference any of these categories
      await tx
        .update(schema.transactions)
        .set({ category_id: null })
        .where(
          and(
            inArray(schema.transactions.category_id, allIdsToDelete),
            eq(schema.transactions.user_id, userId),
          ),
        );
    }

    // Reset category_id on receipt_items that reference any of these categories
    await tx
      .update(schema.receipt_items)
      .set({ category_id: null })
      .where(inArray(schema.receipt_items.category_id, allIdsToDelete));

    // Delete categorization_rules that reference any of these categories
    await tx
      .delete(schema.categorization_rules)
      .where(
        and(
          inArray(schema.categorization_rules.category_id, allIdsToDelete),
          eq(schema.categorization_rules.user_id, userId),
        ),
      );

    // Delete the ledger rows of those budgets first: they reference budgets.
    await tx.delete(schema.budget_notifications).where(
      and(
        eq(schema.budget_notifications.user_id, userId),
        inArray(
          schema.budget_notifications.budget_id,
          tx
            .select({ id: schema.budgets.id })
            .from(schema.budgets)
            .where(
              and(
                inArray(schema.budgets.category_id, allIdsToDelete),
                eq(schema.budgets.user_id, userId),
              ),
            ),
        ),
      ),
    );

    // Delete budgets on any of these categories. With a reassignment target
    // they are not moved: the target may already have its own budget.
    await tx
      .delete(schema.budgets)
      .where(
        and(
          inArray(schema.budgets.category_id, allIdsToDelete),
          eq(schema.budgets.user_id, userId),
        ),
      );

    // Delete all descendant categories first, then the target
    await tx
      .delete(schema.categories)
      .where(
        and(
          inArray(schema.categories.id, allIdsToDelete),
          eq(schema.categories.user_id, userId),
        ),
      );

    return { success: true };
  });
}
