CREATE TABLE "autoplay_adds" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"track_id" integer NOT NULL,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "itunes_cache" (
	"key" text PRIMARY KEY NOT NULL,
	"value" jsonb NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "quick_skips" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"track_id" integer NOT NULL,
	"auto" boolean DEFAULT false NOT NULL,
	"skipped_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "plays" ADD COLUMN "via_autoplay" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "autoplay_adds" ADD CONSTRAINT "autoplay_adds_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "autoplay_adds" ADD CONSTRAINT "autoplay_adds_track_id_tracks_id_fk" FOREIGN KEY ("track_id") REFERENCES "public"."tracks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quick_skips" ADD CONSTRAINT "quick_skips_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quick_skips" ADD CONSTRAINT "quick_skips_track_id_tracks_id_fk" FOREIGN KEY ("track_id") REFERENCES "public"."tracks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "autoplay_adds_user_time_idx" ON "autoplay_adds" USING btree ("user_id","added_at");--> statement-breakpoint
CREATE INDEX "autoplay_adds_user_track_idx" ON "autoplay_adds" USING btree ("user_id","track_id");--> statement-breakpoint
CREATE INDEX "itunes_cache_expires_idx" ON "itunes_cache" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "quick_skips_user_time_idx" ON "quick_skips" USING btree ("user_id","skipped_at");