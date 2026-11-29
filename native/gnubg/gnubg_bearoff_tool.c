/* SPDX-License-Identifier: GPL-3.0-or-later */

/*
 * Minimal native host wrapper around upstream GNUbg makebearoff.c so the
 * capsule build can generate the standard one-sided (gnubg_os0.bd) and
 * two-sided (gnubg_ts0.bd) bearoff databases directly from the authenticated
 * GNUbg 1.08.003 source without desktop GLib/GTK/flex dependencies.
 */

#define _POSIX_C_SOURCE 200809L

#include "config.h"

#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#include <glib.h>

/* Suppress desktop GLib GValue/GType declarations unused by makebearoff. */
#define GLIB_EXT_H 1
static void glib_ext_init(void) {}

typedef enum {
    G_OPTION_ARG_NONE = 0,
    G_OPTION_ARG_STRING,
    G_OPTION_ARG_INT
} GOptionArg;

#define G_OPTION_FLAG_REVERSE 1

typedef struct {
    const char *long_name;
    char short_name;
    int flags;
    GOptionArg arg;
    void *arg_data;
    const char *description;
    const char *arg_description;
} GOptionEntry;

typedef struct {
    int unused;
} GOptionContext;

static GOptionContext *g_option_context_new(const char *parameter_string) {
    (void) parameter_string;
    return NULL;
}
static void g_option_context_add_main_entries(
    GOptionContext *context,
    const GOptionEntry *entries,
    const char *translation_domain
) {
    (void) context;
    (void) entries;
    (void) translation_domain;
}
static gboolean g_option_context_parse(
    GOptionContext *context,
    int *argc,
    char ***argv,
    GError **error
) {
    (void) context;
    (void) argc;
    (void) argv;
    (void) error;
    return TRUE;
}
static void g_option_context_free(GOptionContext *context) {
    (void) context;
}

#define g_unlink(path) unlink(path)
#define g_set_printerr_handler(fn) ((void) (fn))
#define bindtextdomain(domain, dir) ((void) (domain), (void) (dir))
#define textdomain(domain) ((void) (domain))
#define LOCALEDIR ""

static const char *bgc_temp_dir = "/tmp";

FILE *
GetTemporaryFile(const char *nameTemplate, char **retName)
{
    const char *suffix = (nameTemplate && *nameTemplate) ? nameTemplate : "bgXXXXXX";
    size_t len = strlen(bgc_temp_dir) + 1u + strlen(suffix) + 1u;
    char *path = g_malloc(len);
    int fd;
    FILE *file;

    snprintf(path, len, "%s/%s", bgc_temp_dir, suffix);
    fd = mkstemp(path);
    if (fd < 0) {
        g_free(path);
        if (retName)
            *retName = NULL;
        return NULL;
    }
    file = fdopen(fd, "w+b");
    if (!file) {
        close(fd);
        unlink(path);
        g_free(path);
        if (retName)
            *retName = NULL;
        return NULL;
    }
    if (retName)
        *retName = path;
    else
        g_free(path);
    return file;
}

#define main bgc_unused_makebearoff_main
#include "makebearoff.c"
#undef main

int
main(int argc, char **argv)
{
    FILE *os_file;
    FILE *ts_file;

    if (argc != 4) {
        fprintf(stderr, "Usage: %s <temp-dir> <gnubg_os0.bd> <gnubg_ts0.bd>\n", argv[0]);
        return EXIT_FAILURE;
    }
    bgc_temp_dir = argv[1];
    /* makebearoff only uses GenerateMoves's aMoves buffer, not neural nets. */
    nnRace.cHidden = 1;
    nnRace.cInput = 1;
    nnCrashed.cHidden = 1;
    nnCrashed.cInput = 1;
    nnContact.cHidden = 1;
    nnContact.cInput = 1;
    MT_InitThreads();

    os_file = fopen(argv[2], "w+b");
    if (!os_file) {
        perror(argv[2]);
        return EXIT_FAILURE;
    }
    generate_os(6, TRUE, TRUE, TRUE, 7999999, NULL, os_file);
    if (fclose(os_file) != 0) {
        perror(argv[2]);
        return EXIT_FAILURE;
    }

    ts_file = fopen(argv[3], "w+b");
    if (!ts_file) {
        perror(argv[3]);
        return EXIT_FAILURE;
    }
    generate_ts(6, 6, TRUE, TRUE, 100000000, NULL, ts_file);
    if (fclose(ts_file) != 0) {
        perror(argv[3]);
        return EXIT_FAILURE;
    }

    return EXIT_SUCCESS;
}
