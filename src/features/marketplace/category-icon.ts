import {
  Baby,
  Bike,
  BookOpen,
  Car,
  Gem,
  Laptop,
  LayoutGrid,
  type LucideIcon,
  Shirt,
  Smartphone,
  Sofa,
  Tag,
} from "lucide-react";

/** An icon per seeded category slug; a category added later in content settings gets the tag. */
export const CATEGORY_ICON: Readonly<Record<string, LucideIcon>> = {
  electronics: Laptop,
  mobiles: Smartphone,
  home: Sofa,
  fashion: Shirt,
  kids: Baby,
  sports: Bike,
  books: BookOpen,
  vehicles: Car,
  collectibles: Gem,
  other: LayoutGrid,
};

export const categoryIcon = (slug: string | null | undefined): LucideIcon =>
  (slug ? CATEGORY_ICON[slug] : undefined) ?? Tag;
