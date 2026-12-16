// libavcodec binds this dictionary key at launch, even for software codecs.
// The private library re-exports Darling's CoreMedia for every other import.
const void *const kCMFormatDescriptionExtension_VerbatimSampleDescription =
    __builtin___CFStringMakeConstantString("VerbatimSampleDescription");
