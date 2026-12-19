import { heroui } from '@heroui/react'

/** Z-Cloud signal green: #1ed760 on dark, deepened for contrast on light surfaces. */
const darkGreen = {
    50: '#052e16',
    100: '#064e26',
    200: '#0b7a3e',
    300: '#86efac',
    400: '#5fe08d',
    500: '#1ed760',
    600: '#3be078',
    700: '#6be896',
    800: '#a5f2bd',
    900: '#d7fae2',
    DEFAULT: '#1ed760',
    foreground: '#04140a',
}

const lightGreen = {
    50: '#effbf3',
    100: '#d8f6e3',
    200: '#b3ecc9',
    300: '#7edda6',
    400: '#4bd886',
    500: '#1ed760',
    600: '#18b553',
    700: '#15803d',
    800: '#166534',
    900: '#14532d',
    DEFAULT: '#15803d',
    foreground: '#ffffff',
}

/** Z-Station Studio's graphite dark ramp, shared by the sibling apps. */
const darkGraphite = {
    50: '#18181b',
    100: '#27272a',
    200: '#3f3f46',
    300: '#52525b',
    400: '#71717a',
    500: '#a1a1aa',
    600: '#d4d4d8',
    700: '#e4e4e7',
    800: '#f4f4f5',
    900: '#fafafa',
    DEFAULT: '#3f3f46',
    foreground: '#ffffff',
}

export default heroui({
    themes: {
        light: {
            extend: 'light',
            colors: {
                background: '#f4f4f5',
                foreground: '#18181b',
                focus: '#15803d',
                divider: 'rgba(24, 24, 27, 0.08)',
                content1: { DEFAULT: '#ffffff', foreground: '#18181b' },
                content2: { DEFAULT: '#ececee', foreground: '#18181b' },
                content3: { DEFAULT: '#e4e4e7', foreground: '#18181b' },
                content4: { DEFAULT: '#d4d4d8', foreground: '#18181b' },
                primary: lightGreen,
                success: lightGreen,
            },
        },
        dark: {
            extend: 'dark',
            colors: {
                background: '#121316',
                foreground: '#e9ebee',
                focus: '#1ed760',
                overlay: '#000000',
                divider: 'rgba(255, 255, 255, 0.08)',
                content1: { DEFAULT: '#17191c', foreground: '#e9ebee' },
                content2: { DEFAULT: '#1e2125', foreground: '#e9ebee' },
                content3: { DEFAULT: '#25292e', foreground: '#e9ebee' },
                content4: { DEFAULT: '#52525b', foreground: '#d4d4d8' },
                default: darkGraphite,
                primary: darkGreen,
                success: darkGreen,
                warning: {
                    50: '#312107',
                    100: '#62420e',
                    200: '#936316',
                    300: '#c4841d',
                    400: '#f5a524',
                    500: '#f7b750',
                    600: '#f9c97c',
                    700: '#fbdba7',
                    800: '#fdedd3',
                    900: '#fefce8',
                    DEFAULT: '#d6a24a',
                    foreground: '#1a1204',
                },
                danger: {
                    50: '#310413',
                    100: '#610726',
                    200: '#920b3a',
                    300: '#c20e4d',
                    400: '#f31260',
                    500: '#f54180',
                    600: '#f871a0',
                    700: '#faa0bf',
                    800: '#fdd0df',
                    900: '#fee7ef',
                    DEFAULT: '#e5676c',
                    foreground: '#1a0607',
                },
            },
        },
    },
})
