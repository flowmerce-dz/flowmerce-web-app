// Catégories de produits d'un marchand. La valeur stockée
// (Vendor.vendorCategories) est en anglais (`VENDOR_CATEGORIES`), le libellé
// affiché en français. Le marchand les choisit en activant son compte, puis
// les modifie depuis /dashboard/profile.

import { z } from "zod";
import { VENDOR_CATEGORIES, type VendorCategory } from "@/lib/constants";

// Ordre d'affichage. `satisfies` empêche une valeur hors de VENDOR_CATEGORIES ;
// un test vérifie qu'aucune n'est oubliée.
export const SUGGESTED_CATEGORIES = [
  { value: "Electronics", label: "Électronique" },
  { value: "Clothing", label: "Vêtements" },
  { value: "Shoes", label: "Chaussures" },
  { value: "Beauty", label: "Beauté" },
  { value: "Appliances", label: "Électroménager" },
  { value: "Books", label: "Livres" },
  { value: "Toys", label: "Jouets" },
  { value: "Sports", label: "Sport" },
  { value: "Home", label: "Maison" },
  { value: "Food", label: "Alimentation" },
] as const satisfies readonly { value: VendorCategory; label: string }[];

export function isVendorCategory(value: unknown): value is VendorCategory {
  return typeof value === "string" && (VENDOR_CATEGORIES as readonly string[]).includes(value);
}

export const CATEGORIES_REQUIRED_MESSAGE = "Choisissez au moins une catégorie.";

/**
 * Seule validation des catégories d'un marchand : valeurs de
 * `VENDOR_CATEGORIES` uniquement, doublons retirés, au moins une.
 */
export const vendorCategoriesSchema = z
  .array(
    z.enum(VENDOR_CATEGORIES, {
      errorMap: () => ({ message: "Catégorie inconnue." }),
    }),
    { errorMap: () => ({ message: CATEGORIES_REQUIRED_MESSAGE }) },
  )
  .min(1, CATEGORIES_REQUIRED_MESSAGE)
  .transform((list) => [...new Set(list)]);

const LABEL_BY_FOLDED_VALUE = new Map<string, string>(
  SUGGESTED_CATEGORIES.map((c) => [c.value.toLowerCase(), c.label]),
);

/**
 * Libellé français d'une catégorie (« Vêtements » pour `Clothing`), sans tenir
 * compte de la casse. Une valeur hors liste (ancien compte, saisie libre d'une
 * intégration) est restituée telle quelle.
 */
export function categoryLabel(value: string): string {
  return LABEL_BY_FOLDED_VALUE.get(value.trim().toLowerCase()) ?? value;
}

/**
 * Catégories reconnues d'un marchand, sans doublon, dans l'ordre d'affichage.
 * Les valeurs hors `VENDOR_CATEGORIES` (anciens comptes) sont écartées : elles
 * ne peuvent porter ni règle ni option de formulaire.
 */
export function vendorCategoryList(categories: readonly string[] | null | undefined): VendorCategory[] {
  const owned = new Set(categories ?? []);
  return SUGGESTED_CATEGORIES.map((c) => c.value).filter((v) => owned.has(v));
}
