package main

import (
	"context"
	"database/sql"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"time"

	_ "github.com/jackc/pgx/v5/stdlib"
)

func getenv(key, def string) string {
	if v, ok := os.LookupEnv(key); ok && v != "" {
		return v
	}
	return def
}

func main() {
	log := slog.New(slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{Level: slog.LevelInfo}))
	addr := getenv("ADDR", ":8080")
	dsn := getenv("DATABASE_URL", "postgres://postgres:postgres@db:5432/trellolite?sslmode=disable")

	db, err := sql.Open("pgx", dsn)
	if err != nil {
		log.Error("db open", "err", err)
		os.Exit(1)
	}
	defer db.Close()
	db.SetMaxOpenConns(10)
	db.SetMaxIdleConns(5)
	db.SetConnMaxLifetime(30 * time.Minute)

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := db.PingContext(ctx); err != nil {
		log.Error("db ping", "err", err)
		os.Exit(1)
	}

	store := NewStore(db)
	if err := store.Migrate(context.Background()); err != nil {
		log.Error("migrate", "err", err)
		os.Exit(1)
	}

	mux := http.NewServeMux()
	fs := http.FileServer(http.Dir("./web"))

	// Helper to serve auth pages without caching
	noStore := func(w http.ResponseWriter) {
		w.Header().Set("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0")
		w.Header().Set("Pragma", "no-cache")
		w.Header().Set("Expires", "0")
	}

	// Explicit handlers for auth pages to avoid any accidental rewrites and disable caching
	mux.HandleFunc("GET /web/login.html", func(w http.ResponseWriter, r *http.Request) {
		noStore(w)
		http.ServeFile(w, r, "./web/login.html")
	})
	mux.HandleFunc("GET /web/register.html", func(w http.ResponseWriter, r *http.Request) {
		noStore(w)
		http.ServeFile(w, r, "./web/register.html")
	})
	mux.HandleFunc("GET /web/admin.html", func(w http.ResponseWriter, r *http.Request) {
		noStore(w)
		http.ServeFile(w, r, "./web/admin.html")
	}) // Gate the root index behind auth: exact path only
	mux.HandleFunc("GET /", func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/" {
			// Not root: let other handlers (e.g., /web/) process
			http.NotFound(w, r)
			return
		}
		cookieName := getenv("SESSION_COOKIE_NAME", "trellolite_sess")
		if c, err := r.Cookie(cookieName); err == nil && c.Value != "" {
			// Validate session token; don't trust mere presence of cookie
			if u, err := store.UserBySession(r.Context(), c.Value); err == nil && u.ID != 0 {
				http.ServeFile(w, r, "./web/index.html")
				return
			}
			// Clear stale/invalid cookie to avoid loops into index.html -> login
			http.SetCookie(w, &http.Cookie{
				Name:     cookieName,
				Value:    "",
				Path:     "/",
				HttpOnly: true,
				Secure:   secureCookies(),
				SameSite: http.SameSiteLaxMode,
				Expires:  time.Unix(0, 0),
				MaxAge:   -1,
			})
		}
		noStore(w)
		// Preserve only a validated reference, never a caller-supplied redirect.
		if code := r.URL.Query().Get("card"); cardCodeFormat.MatchString(code) {
			http.Redirect(w, r, "/web/login.html?card="+code, http.StatusFound)
			return
		}
		// Unauthenticated: show public home/landing page with links to login/register
		http.ServeFile(w, r, "./web/home.html")
	})

	// Static assets under /web/
	mux.Handle("GET /web/", http.StripPrefix("/web/", fs))

	// Public legal page
	mux.HandleFunc("GET /privacy", func(w http.ResponseWriter, r *http.Request) {
		http.ServeFile(w, r, "./web/privacy.html")
	})

	// Public about page
	mux.HandleFunc("GET /about", func(w http.ResponseWriter, r *http.Request) {
		http.ServeFile(w, r, "./web/about.html")
	})

	api := newAPI(store, log)
	api.routes(mux)
	workerCtx, stopWorker := context.WithCancel(context.Background())
	defer stopWorker()
	go api.assignmentWorker(workerCtx)
	go api.attachmentDraftWorker(workerCtx)

	srv := &http.Server{Addr: addr, Handler: withLogging(log, withBrowserSecurity(mux)),
		ReadTimeout: 15 * time.Second, ReadHeaderTimeout: 10 * time.Second,
		WriteTimeout: 30 * time.Second, IdleTimeout: 120 * time.Second}

	go func() {
		log.Info("listening", "addr", addr)
		if err := srv.ListenAndServe(); !errors.Is(err, http.ErrServerClosed) && err != nil {
			log.Error("listen", "err", err)
		}
	}()

	sig := make(chan os.Signal, 1)
	signal.Notify(sig, os.Interrupt)
	<-sig
	log.Info("shutting down")
	ctxSh, cancelSh := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancelSh()
	if err := srv.Shutdown(ctxSh); err != nil {
		log.Error("shutdown", "err", err)
	}
}
