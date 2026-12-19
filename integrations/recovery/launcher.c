#include <unistd.h>
#include <stdio.h>
#include <stdlib.h>
#include <limits.h>
int main(void) {
    char script[PATH_MAX];
    const char *home = getenv("HOME");
    if (!home || snprintf(script, sizeof(script), "%s/Library/Application Support/T3 Attested Recovery/run.sh", home) >= (int)sizeof(script)) return 1;
    execl("/bin/bash","bash",script,(char *)NULL);
    perror("T3 Conversation Recovery");
    return 126;
}
