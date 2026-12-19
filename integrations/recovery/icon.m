#import <AppKit/AppKit.h>
int main(int argc, char **argv) { @autoreleasepool {
    if(argc!=3)return 2;
    NSString *path=@(argv[2]);
    NSImage *icon = [[NSImage alloc] initWithContentsOfFile:@(argv[1])];
    if(!icon || ![icon isValid])return 3;
    NSWorkspace *workspace = [NSWorkspace sharedWorkspace];
    BOOL result=[workspace setIcon:icon forFile:path options:0];
    printf("Applied T3 icon: %d\n",result);
    return result?0:4;
} }
