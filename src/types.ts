import { z } from 'zod';
export const Category = z.enum(['architecture','pitfall','preference','convention','general']);
export const Scope = z.enum(['project','global']);
export const ScopeFilter = z.enum(['project','global','all']);
export const Content = z.string().trim().min(1).max(4000);
export const Tags = z.array(z.string().trim().min(1).max(64)).max(10);
export const Importance = z.number().int().min(1).max(5);
export const Id = z.string().uuid();
export const StoreSchema = z.object({ content:Content, category:Category.default('general'), tags:Tags.default([]), importance:Importance.default(3), scope:Scope.default('project') });
export const SearchSchema = z.object({query:z.string().trim().min(1).max(1000),limit:z.number().int().min(1).max(20).default(5),category:Category.optional(),scope:ScopeFilter.default('all'),touch:z.boolean().default(true)});
export const UpdateSchema = z.object({id:Id,content:Content.optional(),category:Category.optional(),tags:Tags.optional(),importance:Importance.optional(),expected_revision:z.number().int().positive().optional()});
export const ListSchema = z.object({limit:z.number().int().min(1).max(50).default(20),offset:z.number().int().min(0).max(100000).default(0),category:Category.optional(),scope:ScopeFilter.default('all'),sortBy:z.enum(['updated_at','importance','access_count']).default('updated_at')});
export type StoreInput=z.infer<typeof StoreSchema>; export type SearchInput=z.infer<typeof SearchSchema>; export type UpdateInput=z.infer<typeof UpdateSchema>; export type ListInput=z.infer<typeof ListSchema>;
export interface Memory { id:string; content:string; category:z.infer<typeof Category>; tags:string[]; scope:z.infer<typeof Scope>; importance:number; access_count:number; created_at:number; updated_at:number; last_accessed_at:number; revision:number }
export type Match=Memory & {score:number; match:{keyword_rank:number|null; semantic_rank:number|null; similarity:number|null}};
export interface Filter {category?:z.infer<typeof Category>;scope?:z.infer<typeof ScopeFilter>}
