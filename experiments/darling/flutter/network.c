// The connectivity plugin asks Swift's Network overlay about ultra-
// constrained links. This Linux desktop profile has no satellite link.
__attribute__((swiftcall)) _Bool isUltraConstrained(void) __asm__("_$s7Network6NWPathV18isUltraConstrainedSbvg");
__attribute__((swiftcall)) _Bool isUltraConstrained(void) {
    return 0;
}
